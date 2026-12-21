import type { EntityManager } from 'typeorm';
import type { Fecha } from '../../core/meses';
import type { MetodoReembolsoReporte } from '../../core/reembolso';
import type { Metodo } from '../../core/tipos';
import type { GastoDelDiaDto } from './reportes.dto';

/**
 * Agregados del reporte de cierre (spec 012, D-4): las sumas se hacen en SQL, sin cargar tickets en memoria. Mismo criterio que
 * `cierres/movimientos.ts`: la zona se aplica a los límites (D-T2) para usar `tickets_creado` y `gastos_creado`, un ticket cuenta si
 * está `vigente` y un gasto si está `registrado`. Corren con el `EntityManager` de la petición (contexto RLS); `tz` = `privadas.zona_horaria`.
 */

/** `creado_en` dentro de los días locales `$2`..`$3` (inclusive) en la zona `$4`. */
const entreDias = (col = 'creado_en') => `${col} >= (CAST($2 AS date)::timestamp AT TIME ZONE $4) AND ${col} < ((CAST($3 AS date) + 1)::timestamp AT TIME ZONE $4)`;
const ENTRE_DIAS = entreDias();

/** Fecha local del primer ticket o gasto de la privada (riesgo 1: el YTD del primer año sale corto); nula si no hay ninguno. */
export async function datosDesde(m: EntityManager, privadaId: string, tz: string): Promise<Fecha | null> {
  const [fila]: { desde: string | null }[] = await m.query(
    `SELECT ((least((SELECT min(creado_en) FROM tickets WHERE privada_id = $1), (SELECT min(creado_en) FROM gastos WHERE privada_id = $1)) AT TIME ZONE $2)::date)::text AS desde`,
    [privadaId, tz],
  );
  return fila.desde;
}

/** Tickets vigentes por día local y método entre `desde` y `hasta` (una consulta da DÍA, MTD, YTD y la recaudación diaria). */
export async function ingresosPorDia(m: EntityManager, privadaId: string, tz: string, desde: Fecha, hasta: Fecha) {
  const filas: { fecha: string; metodo: Metodo; centavos: string; tickets: number }[] = await m.query(
    `SELECT ((creado_en AT TIME ZONE $4)::date)::text AS fecha, metodo, sum(total_centavos)::text AS centavos, count(*)::int AS tickets
     FROM tickets WHERE privada_id = $1 AND estado = 'vigente' AND ${ENTRE_DIAS}
     GROUP BY 1, 2 ORDER BY 1, 2`,
    [privadaId, desde, hasta, tz],
  );
  return filas.map((f) => ({ fecha: f.fecha, metodo: f.metodo, centavos: Number(f.centavos), tickets: f.tickets }));
}

/** Gastos registrados por día local entre `desde` y `hasta`. */
export async function gastosPorDia(m: EntityManager, privadaId: string, tz: string, desde: Fecha, hasta: Fecha) {
  const filas: { fecha: string; centavos: string }[] = await m.query(
    `SELECT ((creado_en AT TIME ZONE $4)::date)::text AS fecha, sum(monto_centavos)::text AS centavos
     FROM gastos WHERE privada_id = $1 AND estado = 'registrado' AND ${ENTRE_DIAS}
     GROUP BY 1 ORDER BY 1`,
    [privadaId, desde, hasta, tz],
  );
  return filas.map((f) => ({ fecha: f.fecha, centavos: Number(f.centavos) }));
}

/**
 * Spec 019: reembolsos por suspensión por día local y método entre `desde` y `hasta`. Un reembolso cuenta el día en que se aprobó (como
 * en el cierre, `cierres/movimientos.ts`); no se cancela ni se edita, así que no hay estado que filtrar.
 * T-0 019 (Q1): más las devoluciones a la tarjeta (`en_linea`, «Reembolsos · En línea») el día en que se hicieron (`hecha_en`: el dinero
 * vuelve a la tarjeta cuando el barrido hace el `/refund`); las pendientes y retenidas no. La caja y el corte no las ven.
 * Spec 025, T-3: la devolución por suspensión de un cargo SPEI (`forma = 'manual'`) es un reembolso por transferencia («Reembolsos ·
 * Transferencia») el día en que la oficina la registró (`hecha_en`); tampoco resta del efectivo en caja. La devolución manual de un pago
 * SPEI que no se aplicó no está aquí: ese dinero nunca fue ingreso (sin ticket, o con el ticket ya anulado).
 */
export async function reembolsosPorDia(m: EntityManager, privadaId: string, tz: string, desde: Fecha, hasta: Fecha) {
  const filas: { fecha: string; metodo: MetodoReembolsoReporte; centavos: string }[] = await m.query(
    `SELECT fecha, metodo, sum(centavos)::text AS centavos FROM (
       SELECT ((creado_en AT TIME ZONE $4)::date)::text AS fecha, metodo, monto_centavos AS centavos
         FROM reembolsos WHERE privada_id = $1 AND ${ENTRE_DIAS}
       UNION ALL
       SELECT ((hecha_en AT TIME ZONE $4)::date)::text, CASE forma WHEN 'manual' THEN 'transferencia' ELSE 'en_linea' END, monto_centavos
         FROM pagos_en_linea_devoluciones WHERE privada_id = $1 AND estado = 'hecha' AND ${entreDias('hecha_en')}
     ) x GROUP BY 1, 2 ORDER BY 1, 2`,
    [privadaId, desde, hasta, tz],
  );
  return filas.map((f) => ({ fecha: f.fecha, metodo: f.metodo, centavos: Number(f.centavos) }));
}

/**
 * Spec 025: el cargo por servicio en línea (SPEI) de los tickets vigentes por día local entre `desde` y `hasta`. Va aparte de
 * `ingresosPorDia` (que suma `total_centavos`, sin el cargo): en el reporte es un renglón informativo, fuera del `granTotal`. Solo los días
 * con cargo.
 */
export async function cargoServicioPorDia(m: EntityManager, privadaId: string, tz: string, desde: Fecha, hasta: Fecha) {
  const filas: { fecha: string; centavos: string }[] = await m.query(
    `SELECT ((creado_en AT TIME ZONE $4)::date)::text AS fecha, sum(cargo_servicio_centavos)::text AS centavos
     FROM tickets WHERE privada_id = $1 AND estado = 'vigente' AND cargo_servicio_centavos > 0 AND ${ENTRE_DIAS}
     GROUP BY 1 ORDER BY 1`,
    [privadaId, desde, hasta, tz],
  );
  return filas.map((f) => ({ fecha: f.fecha, centavos: Number(f.centavos) }));
}

/** Productividad del día (D-2, D-11): tickets vigentes por hora de reloj local y titulares distintos atendidos. */
export async function productividadDelDia(m: EntityManager, privadaId: string, tz: string, dia: Fecha) {
  const horas: { hora: number; tickets: number; total: string }[] = await m.query(
    `SELECT extract(hour FROM creado_en AT TIME ZONE $4)::int AS hora, count(*)::int AS tickets, sum(total_centavos)::text AS total
     FROM tickets WHERE privada_id = $1 AND estado = 'vigente' AND ${ENTRE_DIAS}
     GROUP BY 1 ORDER BY 1`,
    [privadaId, dia, dia, tz],
  );
  const [clientes]: { n: number }[] = await m.query(
    `SELECT count(DISTINCT titular_id)::int AS n FROM tickets WHERE privada_id = $1 AND estado = 'vigente' AND ${ENTRE_DIAS}`,
    [privadaId, dia, dia, tz],
  );
  return { horas: horas.map((h) => ({ hora: h.hora, tickets: h.tickets, totalCentavos: Number(h.total) })), clientesAtendidos: clientes.n };
}

/** Todos los gastos del día local (también los cancelados), por folio, con quien los registró. */
export async function gastosDelDia(m: EntityManager, privadaId: string, tz: string, dia: Fecha): Promise<GastoDelDiaDto[]> {
  const filas: { folio: string; hora: string; concepto: string; autorizo: string | null; usuario_id: string; nombre: string | null; estado: 'registrado' | 'cancelado'; monto: string }[] =
    await m.query(
      `SELECT g.folio, to_char(g.creado_en AT TIME ZONE $4, 'HH24:MI') AS hora, g.concepto, g.autorizo, g.usuario_id, u.nombre, g.estado, g.monto_centavos AS monto
       FROM gastos g LEFT JOIN usuarios u ON u.id = g.usuario_id
       WHERE g.privada_id = $1 AND ${entreDias('g.creado_en')}
       ORDER BY g.folio`,
      [privadaId, dia, dia, tz],
    );
  return filas.map((f) => ({
    folio: Number(f.folio), hora: f.hora, concepto: f.concepto, autorizo: f.autorizo, registradoPor: { id: f.usuario_id, nombre: f.nombre ?? '' }, estado: f.estado, montoCentavos: Number(f.monto),
  }));
}
