import { Inject, Injectable, Logger } from '@nestjs/common';
import { ALMACEN_ARCHIVOS, type AlmacenArchivos, ErrorAlmacen } from '../../comun/almacen-archivos';
import type { ContextoSistema } from '../../db/contexto';
import { PurgaAltasDb } from '../../db/altas-en-espera';
import { TareaDb } from '../../db/tarea';

const LOTE = 100;

export interface ConteoPurga {
  /** Anclas que quedaron sin datos personales. */
  altas: number;
  /** Objetos borrados del almacén. */
  borrados: number;
  fallidos: number;
}

/** Lo que queda como descripción de un adicional que nadie ligó (cumple `descripcion_ck`: 1 a 40 caracteres). */
export const DESCRIPCION_PURGADA = 'Archivo purgado';

/**
 * La purga de altas en espera (spec 050, D2 y A2). La corre cada hora la CLI `altas-purga.js`; una ancla con `expira_en` vencido:
 * 1. en una transacción, con la ancla FOR UPDATE: sus documentos sin titular que seguían en espera o subiendo pasan a `fallido` (ya no pueden
 *    ligarse ni activarse), las firmas y las hojas impresas que nadie ligó se borran, sus códigos del celular se cancelan, los adicionales sin titular pierden su descripción (queda «Archivo purgado») y la ancla se queda sin nombre, unidad ni `datos` (spec 051), con su enlace de pre-registro cancelado;
 * 2. fuera de la transacción, se borran del almacén los objetos de sus documentos que nadie ligó (también los reemplazados);
 * 3. se anota `objeto_borrado_en` y, si ya no queda ninguno, la ancla queda `purgada_en`. Lo que no se pudo borrar se reintenta en la siguiente.
 * Lo ligado a un titular no se toca. Ni el log ni la bitácora dicen de quién era.
 */
@Injectable()
export class PurgaAltasEnEspera {
  private readonly log = new Logger('AltasPurga');

  constructor(
    private readonly tarea: TareaDb,
    private readonly db: PurgaAltasDb,
    @Inject(ALMACEN_ARCHIVOS) private readonly almacen: AlmacenArchivos | null,
  ) {}

  async correr({ lote = LOTE }: { lote?: number } = {}): Promise<ConteoPurga | 'ocupado'> {
    const candado = await this.db.candado();
    if (!candado) return 'ocupado';
    try {
      const total: ConteoPurga = { altas: 0, borrados: 0, fallidos: 0 };
      for (const p of await this.db.privadas()) {
        try {
          const r = await this.privada(p, lote);
          for (const k of ['altas', 'borrados', 'fallidos'] as const) total[k] += r[k];
        } catch {
          // Una privada con problemas no detiene a las demás.
          total.fallidos++;
          this.log.error(`altas-purga privada=${p.privadaId} falló la base de datos`);
        }
      }
      this.log.log(`altas-purga altas=${total.altas} borrados=${total.borrados} fallidos=${total.fallidos}`);
      return total;
    } finally {
      await candado.soltar();
    }
  }

  private async privada(p: ContextoSistema, lote: number): Promise<ConteoPurga> {
    const r: ConteoPurga = { altas: 0, borrados: 0, fallidos: 0 };
    // Lo ya intentado en esta corrida no vuelve a salir.
    const vistas: string[] = [];
    for (;;) {
      const { altas, objetos } = await this.tarea.escribir(p, async (m) => {
        const filas: { id: string; con_datos: boolean }[] = await m.query(
          'SELECT id, num_nonnulls(nombre, unidad_id, datos) > 0 AS con_datos FROM altas_en_espera WHERE privada_id = $1 AND purgada_en IS NULL AND expira_en <= now() AND NOT (id = ANY($2)) ORDER BY id LIMIT $3 FOR UPDATE',
          [p.privadaId, vistas, lote],
        );
        const ids = filas.map((f) => f.id);
        if (ids.length === 0) return { altas: [] as string[], objetos: [] as { id: string; clave: string }[] };
        await m.query(
          "UPDATE documentos_titular SET estado = 'fallido', activo_en = NULL, actualizado_en = now() WHERE privada_id = $1 AND alta_id = ANY($2) AND titular_id IS NULL AND estado IN ('en_espera', 'pendiente')",
          [p.privadaId, ids],
        );
        // Las firmas llevan el nombre, el domicilio y el trazo: la fila completa se borra. La app no tiene DELETE; lo hace una función que solo toca lo que
        // nadie ligó de anclas vencidas. Su archivo se borra como los demás, también el de una firma en papel que otra corrigió.
        await m.query('SELECT altas_en_espera_borrar_firmas($1, $2)', [p.privadaId, ids]);
        await m.query(
          "UPDATE documentos_titular SET estado = 'fallido', activo_en = NULL, baja_en = NULL, baja_por = NULL, actualizado_en = now() WHERE privada_id = $1 AND alta_id = ANY($2) AND titular_id IS NULL AND origen = 'firma' AND estado = 'reemplazado'",
          [p.privadaId, ids],
        );
        // `leido` guarda la huella, sin sal, del nombre y el domicilio: se vacía en todos los códigos, también en los ya usados o cancelados.
        await m.query("UPDATE enlaces_firma SET cancelado_en = COALESCE(cancelado_en, now()), leido = '{}', actualizado_en = now() WHERE privada_id = $1 AND alta_id = ANY($2) AND (cancelado_en IS NULL OR leido <> '{}')", [p.privadaId, ids]);
        // La descripción de un adicional es texto libre (puede decir de quién es): lo que nadie ligó se queda con una fija.
        await m.query(
          'UPDATE documentos_titular SET descripcion = $3, actualizado_en = now() WHERE privada_id = $1 AND alta_id = ANY($2) AND titular_id IS NULL AND clase = \'adicional\' AND descripcion <> $3',
          [p.privadaId, ids, DESCRIPCION_PURGADA],
        );
        await m.query('UPDATE enlaces_pre_registro SET cancelado_en = now(), actualizado_en = now() WHERE privada_id = $1 AND alta_id = ANY($2) AND cancelado_en IS NULL', [p.privadaId, ids]);
        await m.query('UPDATE altas_en_espera SET nombre = NULL, unidad_id = NULL, datos = NULL, actualizado_en = now() WHERE privada_id = $1 AND id = ANY($2) AND num_nonnulls(nombre, unidad_id, datos) > 0', [p.privadaId, ids]);
        r.altas += filas.filter((f) => f.con_datos).length;
        const objetos: { id: string; clave: string }[] = await m.query(
          "SELECT id, clave FROM documentos_titular WHERE privada_id = $1 AND alta_id = ANY($2) AND titular_id IS NULL AND estado <> 'activo' AND objeto_borrado_en IS NULL ORDER BY id",
          [p.privadaId, ids],
        );
        return { altas: ids, objetos };
      });
      if (altas.length === 0) break;
      vistas.push(...altas);
      const listos: string[] = [];
      for (const o of this.almacen ? objetos : []) {
        try {
          await this.almacen?.borrar(o.clave);
          listos.push(o.id);
        } catch (e) {
          r.fallidos++;
          this.log.warn(`altas-purga privada=${p.privadaId} ${e instanceof ErrorAlmacen ? e.message : 'falló'}`);
        }
      }
      r.borrados += listos.length;
      await this.tarea.escribir(p, async (m) => {
        if (listos.length > 0) await m.query('UPDATE documentos_titular SET objeto_borrado_en = now(), actualizado_en = now() WHERE privada_id = $1 AND id = ANY($2) AND objeto_borrado_en IS NULL', [p.privadaId, listos]);
        await m.query(
          `UPDATE altas_en_espera a SET purgada_en = now(), actualizado_en = now() WHERE a.privada_id = $1 AND a.id = ANY($2) AND a.purgada_en IS NULL
             AND NOT EXISTS (SELECT 1 FROM documentos_titular d WHERE d.privada_id = a.privada_id AND d.alta_id = a.id AND d.titular_id IS NULL AND d.estado <> 'activo' AND d.objeto_borrado_en IS NULL)`,
          [p.privadaId, altas],
        );
      });
    }
    if (r.altas + r.borrados > 0) {
      await this.tarea.escribir(p, (m) => m.query(
        "INSERT INTO bitacora (empresa_id, privada_id, usuario_id, autor_sistema, entidad, entidad_id, accion, despues) VALUES ($1, $2, NULL, 'documentos', 'documento', $2::uuid::text, 'purgar_altas_en_espera', $3)",
        [p.empresaId, p.privadaId, JSON.stringify(r)],
      ));
    }
    return r;
  }
}
