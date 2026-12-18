import type { EntityManager } from 'typeorm';
import type { DiaSinCerrar, GastoDelCierre, MovimientoPosteriorEntrada, ReembolsoDelCierre, TicketDelCierre } from '../../core/cierre';
import type { Fecha } from '../../core/meses';
import type { Metodo } from '../../core/tipos';
import type { CierreDiaDto } from './cierres.dto';

/**
 * Consultas del dinero de un día local de la privada (spec 011, D-8), reutilizables por el reporte de cierre (012) y la 014.
 * - Día local (D-T2): la zona se aplica a los límites, no a la columna, para usar los índices `tickets_creado` y `gastos_creado`:
 *   `creado_en >= (dia::timestamp AT TIME ZONE tz) AND creado_en < ((dia + 1)::timestamp AT TIME ZONE tz)`.
 * - Un ticket cuenta si `estado = 'vigente'` (D-T3): `en_espera` y `descartado` no son dinero cobrado.
 * - Un gasto cuenta si `estado = 'registrado'`.
 * - Un reembolso (spec 019) siempre cuenta: no se cancela. Solo el efectivo sale de la caja; no hay reembolsos posteriores al cierre
 *   (aprobar uno en un día cerrado es 409 `DIA_CERRADO`, con el candado compartido del cierre).
 * Corren con el `EntityManager` de la petición (contexto RLS); `tz` es `privadas.zona_horaria`.
 */

/** Límites `[desde, hasta)` en `creado_en` para los días locales `desde`..`hasta` (inclusive), con `$2` = desde, `$3` = hasta, `$4` = tz. */
const ENTRE_DIAS = `creado_en >= (CAST($2 AS date)::timestamp AT TIME ZONE $4) AND creado_en < ((CAST($3 AS date) + 1)::timestamp AT TIME ZONE $4)`;

/** Los tickets vigentes del día local, por folio (todos los métodos: el snapshot guarda el desglose). */
export async function ticketsVigentesDelDia(m: EntityManager, privadaId: string, tz: string, dia: Fecha): Promise<TicketDelCierre[]> {
  const filas: { id: string; folio: string | null; metodo: Metodo; total: string }[] = await m.query(
    `SELECT id, folio, metodo, total_centavos AS total FROM tickets
     WHERE privada_id = $1 AND estado = 'vigente' AND ${ENTRE_DIAS}
     ORDER BY folio NULLS LAST, id`,
    [privadaId, dia, dia, tz],
  );
  return filas.map((f) => ({ id: f.id, folio: f.folio === null ? null : Number(f.folio), metodo: f.metodo, totalCentavos: Number(f.total) }));
}

/** Los gastos registrados (no cancelados) del día local, por folio. */
export async function gastosRegistradosDelDia(m: EntityManager, privadaId: string, tz: string, dia: Fecha): Promise<GastoDelCierre[]> {
  const filas: { id: string; folio: string; concepto: string; monto: string }[] = await m.query(
    `SELECT id, folio, concepto, monto_centavos AS monto FROM gastos
     WHERE privada_id = $1 AND estado = 'registrado' AND ${ENTRE_DIAS}
     ORDER BY folio`,
    [privadaId, dia, dia, tz],
  );
  return filas.map((f) => ({ id: f.id, folio: Number(f.folio), concepto: f.concepto, montoCentavos: Number(f.monto) }));
}

/** Los gastos cancelados del día local, sin los de `excluir` (p. ej. los del snapshot, que salen como movimientos posteriores). */
export async function gastosCanceladosDelDia(m: EntityManager, privadaId: string, tz: string, dia: Fecha, excluir: readonly string[] = []): Promise<number> {
  const [fila]: { n: number }[] = await m.query(
    `SELECT count(*)::int AS n FROM gastos
     WHERE privada_id = $1 AND estado = 'cancelado' AND ${ENTRE_DIAS} AND NOT (id = ANY ($5::uuid[]))`,
    [privadaId, dia, dia, tz, excluir],
  );
  return fila.n;
}

export interface ReembolsoDelDia extends ReembolsoDelCierre {
  en: string;
  hora: string;
  titularNombre: string | null;
  autorizoPor: { id: string; nombre: string };
  ticketFolios: number[];
}

/** Spec 019: los reembolsos del día local, por hora, con lo que muestra el corte (concepto, titular, quién aprobó y los folios). */
export async function reembolsosDelDia(m: EntityManager, privadaId: string, tz: string, dia: Fecha): Promise<ReembolsoDelDia[]> {
  const filas: {
    id: string; metodo: 'efectivo' | 'transferencia'; monto: string; ticket_ids: string[]; en: Date; hora: string; numero: string | null; clave: string | null;
    titular: string | null; autorizo_por: string; autorizo: string | null; folios: (string | null)[];
  }[] = await m.query(
    `WITH r AS (SELECT * FROM reembolsos WHERE privada_id = $1 AND ${ENTRE_DIAS})
     SELECT r.id, r.metodo, r.monto_centavos AS monto, r.ticket_ids, r.creado_en AS en, to_char(r.creado_en AT TIME ZONE $4, 'HH24:MI') AS hora,
       g.numero, u.clave, t.nombre AS titular, r.autorizo_por, us.nombre AS autorizo,
       ARRAY(SELECT k.folio FROM tickets k WHERE k.id = ANY (r.ticket_ids) ORDER BY k.folio) AS folios
     FROM r
     LEFT JOIN tags g ON g.id = r.tag_id
     LEFT JOIN titulares t ON t.id = g.titular_id
     LEFT JOIN unidades u ON u.id = r.unidad_id
     LEFT JOIN usuarios us ON us.id = r.autorizo_por
     ORDER BY r.creado_en, r.id`,
    [privadaId, dia, dia, tz],
  );
  return filas.map((f) => ({
    id: f.id, metodo: f.metodo, montoCentavos: Number(f.monto), ticketIds: f.ticket_ids,
    concepto: f.numero ? `Suspensión del TAG ${f.numero}` : `Suspensión de la casa ${f.clave ?? ''}`.trim(),
    en: f.en.toISOString(), hora: f.hora, titularNombre: f.titular, autorizoPor: { id: f.autorizo_por, nombre: f.autorizo ?? '' },
    ticketFolios: f.folios.filter((x): x is string => x !== null).map(Number),
  }));
}

/**
 * Efectivo cobrado, gastos en efectivo y reembolsos en efectivo (spec 019) de cada día local entre `desde` y `hasta` (inclusive), para
 * el arrastre de los días sin cerrar (D-2). Solo salen los días con movimientos: un día sin dinero tiene neto 0 y no cambia el arrastre.
 */
export async function netosPorDia(m: EntityManager, privadaId: string, tz: string, desde: Fecha, hasta: Fecha): Promise<DiaSinCerrar[]> {
  if (desde > hasta) return [];
  const filas: { fecha: string; efectivo: string; gastos: string; reembolsos: string }[] = await m.query(
    `WITH t AS (
       SELECT ((creado_en AT TIME ZONE $4)::date)::text AS fecha, sum(total_centavos) AS efectivo FROM tickets
       WHERE privada_id = $1 AND estado = 'vigente' AND metodo = 'efectivo' AND ${ENTRE_DIAS} GROUP BY 1
     ), g AS (
       SELECT ((creado_en AT TIME ZONE $4)::date)::text AS fecha, sum(monto_centavos) AS gastos FROM gastos
       WHERE privada_id = $1 AND estado = 'registrado' AND ${ENTRE_DIAS} GROUP BY 1
     ), r AS (
       SELECT ((creado_en AT TIME ZONE $4)::date)::text AS fecha, sum(monto_centavos) AS reembolsos FROM reembolsos
       WHERE privada_id = $1 AND metodo = 'efectivo' AND ${ENTRE_DIAS} GROUP BY 1
     )
     SELECT fecha, coalesce(t.efectivo, 0)::text AS efectivo, coalesce(g.gastos, 0)::text AS gastos, coalesce(r.reembolsos, 0)::text AS reembolsos
     FROM t FULL JOIN g USING (fecha) FULL JOIN r USING (fecha) ORDER BY fecha`,
    [privadaId, desde, hasta, tz],
  );
  return filas.map((f) => ({
    fecha: f.fecha, efectivoCobrado: Number(f.efectivo), gastosEfectivo: Number(f.gastos), ...(Number(f.reembolsos) > 0 ? { reembolsosEfectivo: Number(f.reembolsos) } : {}),
  }));
}

export interface MovimientoPosteriorFila extends MovimientoPosteriorEntrada {
  /** Hora local del movimiento en la zona de la privada (HH:mm). */
  hora: string;
}

/**
 * Lo que cambió en la caja de un día cerrado después de congelar su snapshot (D-5, D-12, R-7). Compara contra los ids del snapshot
 * (no contra la hora del cierre): un cobro que se confirmó después de leer el snapshot es posterior aunque su `creado_en` sea anterior.
 * - `ticket_anulado`: un ticket del snapshot que ya no está vigente.
 * - `ticket_cobrado`: un ticket del día que no está en el snapshot y está vigente; si después se anuló, sale también como anulado
 *   (efecto neto 0). Uno que se anuló antes del cierre no es posterior.
 * - `gasto_cancelado`: un gasto del snapshot que ya está cancelado.
 */
export async function movimientosPosteriores(
  m: EntityManager,
  privadaId: string,
  tz: string,
  dia: Fecha,
  snapshot: { ticketIds: readonly string[]; gastoIds: readonly string[]; cerradoEn: Date },
): Promise<MovimientoPosteriorFila[]> {
  const tickets: { tipo: 'ticket_anulado' | 'ticket_cobrado'; folio: string | null; metodo: Metodo; monto: string; en: Date; hora: string }[] = await m.query(
    `WITH del_dia AS (
       SELECT id, folio, metodo, total_centavos, estado, creado_en, coalesce(anulado_en, actualizado_en) AS anulado_en, id = ANY ($5::uuid[]) AS en_snapshot
       FROM tickets WHERE privada_id = $1 AND estado IN ('vigente', 'anulado') AND ${ENTRE_DIAS}
     )
     SELECT 'ticket_anulado' AS tipo, folio, metodo, total_centavos AS monto, anulado_en AS en, to_char(anulado_en AT TIME ZONE $4, 'HH24:MI') AS hora
     FROM del_dia WHERE estado = 'anulado' AND (en_snapshot OR anulado_en > $6)
     UNION ALL
     SELECT 'ticket_cobrado', folio, metodo, total_centavos, creado_en, to_char(creado_en AT TIME ZONE $4, 'HH24:MI')
     FROM del_dia WHERE NOT en_snapshot AND (estado = 'vigente' OR anulado_en > $6)`,
    [privadaId, dia, dia, tz, snapshot.ticketIds, snapshot.cerradoEn],
  );
  const gastos: { folio: string; monto: string; en: Date; hora: string }[] = snapshot.gastoIds.length
    ? await m.query(
        `SELECT folio, monto_centavos AS monto, cancelado_en AS en, to_char(cancelado_en AT TIME ZONE $2, 'HH24:MI') AS hora
         FROM gastos WHERE privada_id = $1 AND estado = 'cancelado' AND id = ANY ($3::uuid[])`,
        [privadaId, tz, snapshot.gastoIds],
      )
    : [];
  return [
    ...tickets.map((t) => ({ tipo: t.tipo, folio: t.folio === null ? null : Number(t.folio), metodo: t.metodo, montoCentavos: Number(t.monto), en: t.en.toISOString(), hora: t.hora })),
    ...gastos.map((g) => ({ tipo: 'gasto_cancelado' as const, folio: Number(g.folio), metodo: null, montoCentavos: Number(g.monto), en: g.en.toISOString(), hora: g.hora })),
  ];
}

/** Los reembolsos del día como los muestran el corte y el reporte 012. */
export function reembolsosDto(xs: readonly ReembolsoDelDia[]): CierreDiaDto['reembolsos'] {
  return xs.map((x) => ({
    id: x.id, en: x.en, hora: x.hora, concepto: x.concepto, titularNombre: x.titularNombre, autorizoPor: x.autorizoPor, metodo: x.metodo, montoCentavos: x.montoCentavos, ticketFolios: x.ticketFolios,
  }));
}
