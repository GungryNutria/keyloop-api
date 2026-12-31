import type { EntityManager } from 'typeorm';
import { type Calendario, diasAlCorte } from '../../core/calendario';
import type { TagDeCarga } from '../../core/carga-panel';
import type { Privada } from '../../db/entidades';

export interface FilaTag {
  id: string;
  numero: string;
  titular_id: string;
  tipo: TagDeCarga['tipo'];
  puesto: string | null;
  nombre: string;
}

/**
 * Los TAGs que la cobranza deja en la carga, en el orden de la carga. No aplica el switch de padres (spec 028): eso lo decide
 * `core/acceso-padres` sobre este resultado, para excluirlos (la carga) o contarlos (`GET /configuracion/acceso-padres`).
 */
export function tagsVigentes(m: EntityManager, p: Privada, hoy: string, calendario: Calendario | null): Promise<FilaTag[]> {
  // Entran los TAGs activos en OK, AVISAR o MOROSO: la función SQL (7 argumentos, con el día de inicio y los días para pagar de hoy, recorridos por el calendario; specs 017 y SCRUM-92) es la misma regla que `core/estado-cobranza`.
  // Spec 019: sin suspensión vigente (`suspendido_vigente` = `core/suspendido#suspendidoVigente`); un reanudado en su periodo entra
  // aunque haya pasado el corte (`reanudado_vigente` = `reanudadoVigente`: SUSPENDER cuenta como la ventana de pago).
  return m.query(
    `SELECT g.id, g.numero, g.titular_id, t.tipo, t.puesto, t.nombre FROM tags g JOIN titulares t ON t.id = g.titular_id
       WHERE g.privada_id = $1 AND g.estado_admin = 'activo' AND t.estado = 'activo'
         AND (estado_cobranza(g.pagado_hasta, g.sin_cobro, $2::date, $3, $4, $5, $6) IN ('OK', 'AVISAR', 'MOROSO')
              OR reanudado_vigente(g.reanudado_periodo, g.pagado_hasta, $2::date, $5))
         AND NOT suspendido_vigente(g.suspendido_desde, $2::date, $5)
       ORDER BY CASE t.tipo WHEN 'residente' THEN 1 WHEN 'proveedor' THEN 2 WHEN 'escolar' THEN 3 WHEN 'visita_programada' THEN 4 ELSE 5 END,
                t.nombre, t.id, g.numero`,
    [p.id, hoy, p.mesesGracia, p.diasAviso, p.diaInicioPeriodo, diasAlCorte(hoy, p.diaInicioPeriodo, p.diasParaPagar, calendario)],
  );
}
