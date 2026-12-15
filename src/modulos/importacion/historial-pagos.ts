import type { EntityManager } from 'typeorm';
import { arranqueDesde, HistorialPagos, unirHistorial } from '../../core/historial-pagos';
import { inicioPeriodo, Mes, siguienteMes } from '../../core/meses';

export type { HistorialPagos, OrigenPago, PagoPeriodo } from '../../core/historial-pagos';

/**
 * Superficie de lectura del historial de pagos (spec 015, D-6; patrón de `unidades/casa.ts`): la única vía por la que la
 * proyección (014: patrón, p_i y backtest) lee los meses pagados por TAG y periodo. Corre con el `EntityManager` de la
 * petición, así que la RLS de la privada aplica. Nunca devuelve importes, método ni ticket: Y, la mezcla de métodos y los
 * totales de 011/012 leen `tickets`/`ticket_renglones` por su cuenta y no deben leer esto.
 */

/** Renglones de servicio que cuentan para el arranque (DP-2): también la cuota de la casa (spec 008). */
const SERVICIO_ARRANQUE = "('mensual', 'anual', 'cuota_unidad')";

export interface ArranquePrivada {
  /** Periodo del primer ticket vigente de servicio, con su fecha local y el D actual (D-7); null si no hay. */
  arranque: Mes | null;
  diaInicio: number;
  zonaHoraria: string;
}

/** El mes de arranque de Keyloop en la privada, con el D y la zona con que se calculó (D-7, AC-6). */
export async function arranquePrivada(m: EntityManager, privadaId: string): Promise<ArranquePrivada> {
  const [fila]: { dia: number; zona: string; primero: string | null }[] = await m.query(
    `SELECT p.dia_inicio_periodo AS dia, p.zona_horaria AS zona,
       (SELECT (min(t.creado_en) AT TIME ZONE p.zona_horaria)::date::text FROM tickets t
        WHERE t.privada_id = p.id AND t.estado = 'vigente'
          AND EXISTS (SELECT 1 FROM ticket_renglones r WHERE r.privada_id = p.id AND r.ticket_id = t.id AND r.tipo IN ${SERVICIO_ARRANQUE})) AS primero
     FROM privadas p WHERE p.id = $1`,
    [privadaId],
  );
  return { arranque: arranqueDesde(fila.primero, fila.dia), diaInicio: fila.dia, zonaHoraria: fila.zona };
}

/** Tickets vigentes de servicio en el periodo de arranque (QC-2): límites del periodo en la zona de la privada. */
export async function ticketsEnArranque(m: EntityManager, privadaId: string, a: ArranquePrivada): Promise<number> {
  if (a.arranque === null) return 0;
  const [{ n }]: { n: number }[] = await m.query(
    `SELECT count(*)::int AS n FROM tickets t
     WHERE t.privada_id = $1 AND t.estado = 'vigente'
       AND t.creado_en >= ($2::timestamp AT TIME ZONE $4) AND t.creado_en < ($3::timestamp AT TIME ZONE $4)
       AND EXISTS (SELECT 1 FROM ticket_renglones r WHERE r.privada_id = t.privada_id AND r.ticket_id = t.id AND r.tipo IN ${SERVICIO_ARRANQUE})`,
    [privadaId, inicioPeriodo(a.arranque, a.diaInicio), inicioPeriodo(siguienteMes(a.arranque), a.diaInicio), a.zonaHoraria],
  );
  return n;
}

/**
 * Meses pagados por TAG y periodo (D-6): el historial importado con meses > 0 y anterior al arranque (el corte también se
 * aplica al leer) más los renglones `mensual`/`anual` de tickets vigentes por `periodoDe(fecha local del ticket, D)`. Sin
 * `cuota_unidad`: la cuota de la casa no es de un TAG.
 */
export async function pagosPorPeriodo(m: EntityManager, privadaId: string): Promise<HistorialPagos> {
  const { arranque, diaInicio, zonaHoraria } = await arranquePrivada(m, privadaId);
  const [importado, renglones]: [{ tag_id: string; mes: string; meses: number }[], { tag_id: string; fecha: string; meses: number }[]] = await Promise.all([
    m.query(
      "SELECT tag_id, to_char(mes, 'YYYY-MM') AS mes, meses_pagados AS meses FROM historial_pagos_importado WHERE privada_id = $1 AND meses_pagados > 0",
      [privadaId],
    ),
    m.query(
      `SELECT r.tag_id, (t.creado_en AT TIME ZONE $2)::date::text AS fecha, r.meses_cubiertos AS meses
       FROM ticket_renglones r JOIN tickets t ON t.id = r.ticket_id
       WHERE t.privada_id = $1 AND r.privada_id = $1 AND t.estado = 'vigente' AND r.tipo IN ('mensual', 'anual')
         AND r.tag_id IS NOT NULL AND r.meses_cubiertos > 0`,
      [privadaId, zonaHoraria],
    ),
  ]);
  return unirHistorial(
    arranque,
    importado.map((f) => ({ tagId: f.tag_id, mes: f.mes, meses: Number(f.meses) })),
    renglones.map((f) => ({ tagId: f.tag_id, fechaLocal: f.fecha, meses: Number(f.meses) })),
    diaInicio,
  );
}
