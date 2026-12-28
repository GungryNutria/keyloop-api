import { Inject, Injectable, Logger } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { ALMACEN_ARCHIVOS, type AlmacenArchivos, ErrorAlmacen } from '../../comun/almacen-archivos';
import { borradoAtrasado, type ConteoBorrado, DIAS_BORRADO, type ResultadoBorrado } from '../../core/documentos';
import type { ContextoSistema } from '../../db/contexto';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { BorradoDb } from '../../db/documentos-borrado';
import { TareaDb } from '../../db/tarea';
import type { EstadoBorradoDto } from './documentos.dto';

const LOTE = 100;
/** Fallos seguidos en una privada: con el almacén caído no tiene caso insistir con todos. Los que fallan pasan al final de la fila de la próxima corrida. */
const MAX_SEGUIDOS = 5;

/**
 * Lo que ya se puede borrar (con `$1` días de espera). Es una lista de lo permitido: un documento firmado (`origen = 'firma'`) solo entra si su firma
 * nunca se completó; reemplazado o eliminado se conserva siempre. `activo` no aparece, y ningún otro estado vuelve a serlo.
 */
const VENCIDO = `objeto_borrado_en IS NULL AND (
  (estado IN ('eliminado', 'reemplazado') AND origen IN ('pdf', 'fotos') AND baja_en < now() - make_interval(days => $1))
  OR (estado IN ('fallido', 'pendiente') AND creado_en < now() - make_interval(days => $1)))`;

/**
 * El borrado programado de documentos (spec 045, G6). Lo corre la CLI `documentos-borrado.js` una vez al día (tarea programada de Coolify):
 * 1. un solo proceso a la vez (candado consultivo de sesión);
 * 2. comprueba que el almacén sea el de estos documentos, buscando algunos vigentes: borrar en otro «funcionaría» sin borrar nada;
 * 3. por privada y en lotes: aparta (una subida interrumpida pasa a `fallido` y ya no puede activarse), borra el objeto fuera de la transacción y lo
 *    anota en `objeto_borrado_en`. Borrar lo que ya no está no es error, así que se puede repetir desde cualquier punto;
 * 4. deja el conteo en la bitácora de la privada y su latido, que el panel usa para avisar si dejó de correr.
 * Ni el log ni la bitácora dicen de quién era cada archivo.
 */
@Injectable()
export class BorradoDocumentos {
  private readonly log = new Logger('DocumentosBorrado');

  constructor(
    private readonly tarea: TareaDb,
    private readonly contexto: ContextoSolicitud,
    private readonly db: BorradoDb,
    @Inject(ALMACEN_ARCHIVOS) private readonly almacen: AlmacenArchivos | null,
  ) {}

  async correr({ lote = LOTE }: { lote?: number } = {}): Promise<ResultadoBorrado> {
    const almacen = this.almacen;
    if (!almacen) return 'apagado';
    const candado = await this.db.candado();
    if (!candado) return 'ocupado';
    try {
      const privadas = await this.db.privadas();
      const total: ConteoBorrado = { borrados: 0, fallidos: 0, vencidos: 0 };
      if (!(await this.esSuAlmacen(almacen, privadas))) {
        this.log.error('ALERTA: el almacén configurado no tiene los documentos vigentes. No se borró nada; revisa DOCUMENTOS_S3_*.');
        await this.db.latir({ ...total, equivocado: true });
        return 'almacen_equivocado';
      }
      for (const p of privadas) {
        try {
          const r = await this.privada(almacen, p, lote);
          for (const k of ['borrados', 'fallidos', 'vencidos'] as const) total[k] += r[k];
        } catch {
          // Una privada con problemas no detiene a las demás.
          total.fallidos++;
          this.log.error(`documentos-borrado privada=${p.privadaId} falló la base de datos`);
        }
      }
      await this.db.latir(total);
      this.log.log(`documentos-borrado borrados=${total.borrados} fallidos=${total.fallidos} vencidos=${total.vencidos}`);
      if (total.fallidos + total.vencidos > 0) this.log.error(`ALERTA: quedan ${total.vencidos} archivos con más de ${DIAS_BORRADO} días sin borrar (${total.fallidos} fallaron ahora).`);
      return total;
    } finally {
      await candado.soltar();
    }
  }

  /** Verdadero si no hay ninguno vigente con qué comparar. Basta encontrar uno: perder un archivo suelto no debe detener el borrado. */
  private async esSuAlmacen(almacen: AlmacenArchivos, privadas: ContextoSistema[]): Promise<boolean> {
    for (const p of privadas) {
      const filas: { clave: string }[] = await this.tarea.escribir(p, (m) => m.query("SELECT clave FROM documentos_titular WHERE privada_id = $1 AND estado = 'activo' ORDER BY activo_en DESC LIMIT 3", [p.privadaId]));
      if (filas.length === 0) continue;
      for (const { clave } of filas) if (await almacen.existe(clave)) return true;
      return false;
    }
    return true;
  }

  private async privada(almacen: AlmacenArchivos, p: ContextoSistema, lote: number): Promise<ConteoBorrado> {
    const r: ConteoBorrado = { borrados: 0, fallidos: 0, vencidos: 0 };
    const [{ inicio }]: { inicio: string }[] = await this.tarea.escribir(p, (m) => m.query('SELECT now()::text AS inicio'));
    let seguidos = 0;
    while (seguidos < MAX_SEGUIDOS) {
      const filas = await this.tarea.escribir(p, (m) => this.apartar(m, p.privadaId, inicio, lote));
      if (filas.length === 0) break;
      const [listos, fallidos]: [string[], string[]] = [[], []];
      for (const f of filas) {
        try {
          await almacen.borrar(f.clave);
          listos.push(f.id);
          seguidos = 0;
        } catch (e) {
          r.fallidos++;
          fallidos.push(f.id);
          this.log.warn(`documentos-borrado privada=${p.privadaId} ${e instanceof ErrorAlmacen ? e.message : 'falló'}`);
          if (++seguidos >= MAX_SEGUIDOS) break;
        }
      }
      // Al final de la fila: así unos cuantos que siempre fallan no impiden llegar a los demás.
      if (fallidos.length > 0) await this.tarea.escribir(p, (m) => m.query("UPDATE documentos_titular SET actualizado_en = clock_timestamp() WHERE privada_id = $1 AND id = ANY($2) AND objeto_borrado_en IS NULL", [p.privadaId, fallidos]));
      if (listos.length > 0) {
        await this.tarea.escribir(p, (m) => m.query("UPDATE documentos_titular SET objeto_borrado_en = now(), actualizado_en = now() WHERE privada_id = $1 AND id = ANY($2) AND estado <> 'activo' AND objeto_borrado_en IS NULL", [p.privadaId, listos]));
        r.borrados += listos.length;
      }
    }
    await this.tarea.escribir(p, async (m) => {
      r.vencidos = await this.vencidos(m, DIAS_BORRADO, p.privadaId);
      if (r.borrados + r.fallidos === 0) return;
      await m.query("INSERT INTO bitacora (empresa_id, privada_id, usuario_id, autor_sistema, entidad, entidad_id, accion, despues) VALUES ($1, $2, NULL, 'documentos', 'documento', $2::uuid::text, 'borrar_archivos', $3)", [
        p.empresaId, p.privadaId, JSON.stringify({ borrados: r.borrados, fallidos: r.fallidos, dias: DIAS_BORRADO }),
      ]);
    });
    return r;
  }

  /** El siguiente lote, primero lo que lleva más sin tocarse; lo ya intentado en esta corrida no vuelve a salir. Bloquea las filas y deja en `fallido` las subidas interrumpidas: desde aquí ninguna puede quedar vigente. */
  private async apartar(m: EntityManager, privadaId: string, inicio: string, lote: number): Promise<{ id: string; clave: string }[]> {
    const filas: { id: string; clave: string }[] = await m.query(`SELECT id, clave FROM documentos_titular WHERE ${VENCIDO} AND privada_id = $2 AND actualizado_en < $3 ORDER BY actualizado_en, id LIMIT $4 FOR UPDATE`, [DIAS_BORRADO, privadaId, inicio, lote]);
    if (filas.length > 0) await m.query("UPDATE documentos_titular SET estado = 'fallido', actualizado_en = now() WHERE privada_id = $1 AND id = ANY($2) AND estado = 'pendiente'", [privadaId, filas.map((f) => f.id)]);
    return filas;
  }

  private async vencidos(m: EntityManager, dias: number, privadaId: string | null): Promise<number> {
    const [{ n }]: { n: number }[] = await m.query(`SELECT count(*)::int AS n FROM documentos_titular WHERE ${VENCIDO} AND ($2::uuid IS NULL OR privada_id = $2)`, [dias, privadaId]);
    return n;
  }

  /** Para el panel del administrador: las privadas de su empresa y la última corrida, que es de todo el servidor. */
  async estado(): Promise<EstadoBorradoDto> {
    if (!this.almacen) return { habilitado: false, ultimaCorridaEn: null, borrados: 0, fallidos: 0, vencidos: 0, alerta: false };
    const m = this.contexto.manager();
    const [ultima]: { corrida_en: Date; ahora: Date; resumen: Partial<ConteoBorrado> & { equivocado?: boolean } }[] = await m.query('SELECT corrida_en, now() AS ahora, resumen FROM documentos_borrado_latido');
    const { borrados = 0, fallidos = 0, equivocado = false } = ultima?.resumen ?? {};
    // Lo que venció desde la última corrida espera a la siguiente: solo es un retraso si ya se saltó dos.
    const retrasados = await this.vencidos(m, DIAS_BORRADO + 2, null);
    return {
      habilitado: true, ultimaCorridaEn: ultima?.corrida_en.toISOString() ?? null, borrados, fallidos, vencidos: await this.vencidos(m, DIAS_BORRADO, null),
      alerta: equivocado || fallidos > 0 || retrasados > 0 || borradoAtrasado(ultima?.corrida_en ?? null, ultima?.ahora ?? new Date()),
    };
  }
}
