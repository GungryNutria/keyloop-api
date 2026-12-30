import type { EntityManager } from 'typeorm';
import type { Fecha } from '../../core/meses';
import type { MetodoReembolsoReporte } from '../../core/reembolso';
import type { Metodo } from '../../core/tipos';
import { CUENTA, EN_INGRESOS, ENTRO } from '../cierres/dinero-ticket';
import type { AjusteCrudo, TicketDelDiaCrudo } from './armar';
import type { GastoDelDiaDto } from './reportes.dto';

/**
 * Agregados del reporte de cierre (spec 012, D-4): las sumas se hacen en SQL, sin cargar tickets en memoria. Mismo criterio que
 * `cierres/movimientos.ts`: la zona se aplica a los límites (D-T2) para usar `tickets_creado` y `gastos_creado`, un ticket cuenta lo
 * que entró, vigente o anulado conservando su cobro (`cierres/dinero-ticket.ts`, spec 043), y un gasto si está `registrado`. Corren con el `EntityManager` de la petición (contexto RLS); `tz` = `privadas.zona_horaria`.
 */

/** `creado_en` dentro de los días locales `$2`..`$3` (inclusive) en la zona `$4`. */
const entreDias = (col = 'creado_en') => `${col} >= (CAST($2 AS date)::timestamp AT TIME ZONE $4) AND ${col} < ((CAST($3 AS date) + 1)::timestamp AT TIME ZONE $4)`;
const ENTRE_DIAS = entreDias();

/** Fecha local del primer ticket o gasto de la privada (riesgo 1: el YTD del primer año sale corto); nula si no hay ninguno. */
export async function datosDesde(m: EntityManager, privadaId: string, tz: string): Promise<Fecha | null> {
  const [fila]: { desde: string | null }[] = await m.query(
    `SELECT ((least((SELECT min(creado_en) FROM tickets WHERE privada_id = $1 AND total_centavos > 0), (SELECT min(creado_en) FROM gastos WHERE privada_id = $1)) AT TIME ZONE $2)::date)::text AS desde`,
    [privadaId, tz],
  );
  return fila.desde;
}

/**
 * Lo que entró por día local y método entre `desde` y `hasta` (una consulta da DÍA, MTD, YTD y la recaudación diaria). `tickets`: los que cobraron algo;
 * `emitidos` (spec 054): los que cuenta la productividad de Día, también el que se cubrió completo con el saldo de un anulado.
 */
export async function ingresosPorDia(m: EntityManager, privadaId: string, tz: string, desde: Fecha, hasta: Fecha) {
  const filas: { fecha: string; metodo: Metodo; centavos: string; tickets: number; emitidos: number }[] = await m.query(
    `SELECT ((creado_en AT TIME ZONE $4)::date)::text AS fecha, metodo, sum(${ENTRO()})::text AS centavos, (count(*) FILTER (WHERE ${ENTRO()} > 0))::int AS tickets, count(*)::int AS emitidos
     FROM tickets WHERE privada_id = $1 AND ${CUENTA()} AND ${ENTRE_DIAS}
     GROUP BY 1, 2 ORDER BY 1, 2`,
    [privadaId, desde, hasta, tz],
  );
  return filas.map((f) => ({ fecha: f.fecha, metodo: f.metodo, centavos: Number(f.centavos), tickets: f.tickets, emitidos: f.emitidos }));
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
 * Spec 025, T-3: la devolución por suspensión de un cargo SPEI (`forma = 'manual'`) también es `en_linea` (sale de la cuenta de
 * InnovAccess, no de la caja; M2 del review) el día en que la oficina la registró (`hecha_en`); tampoco resta del efectivo en caja. La
 * devolución manual de un pago SPEI que no se aplicó no está aquí: ese dinero nunca fue ingreso (sin ticket, o con el ticket ya anulado).
 * Spec 043: más lo devuelto por tickets anulados (al anular o el sobrante), el día en que se entregó.
 */
export async function reembolsosPorDia(m: EntityManager, privadaId: string, tz: string, desde: Fecha, hasta: Fecha) {
  const filas: { fecha: string; metodo: MetodoReembolsoReporte; centavos: string }[] = await m.query(
    `SELECT fecha, metodo, sum(centavos)::text AS centavos FROM (
       SELECT ((creado_en AT TIME ZONE $4)::date)::text AS fecha, metodo, monto_centavos AS centavos
         FROM reembolsos WHERE privada_id = $1 AND ${ENTRE_DIAS}
       UNION ALL
       SELECT ((creado_en AT TIME ZONE $4)::date)::text, metodo, monto_centavos
         FROM devoluciones_ticket WHERE privada_id = $1 AND ${ENTRE_DIAS}
       UNION ALL
       SELECT ((hecha_en AT TIME ZONE $4)::date)::text, 'en_linea', monto_centavos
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

/**
 * Spec 044: el IVA de los tickets con factura vigentes por día local. Es informativo y puede no coincidir con lo que entró ese día. Un anulado no cuenta aunque
 * conserve su cobro: su factura se cancela, y si se cobró de nuevo con factura, ese IVA es el del ticket que lo sustituye. Solo los días con IVA.
 */
export async function ivaPorDia(m: EntityManager, privadaId: string, tz: string, desde: Fecha, hasta: Fecha) {
  const filas: { fecha: string; centavos: string }[] = await m.query(
    `SELECT ((creado_en AT TIME ZONE $4)::date)::text AS fecha, sum(iva_centavos)::text AS centavos
     FROM tickets WHERE privada_id = $1 AND estado = 'vigente' AND iva_centavos > 0 AND ${ENTRE_DIAS}
     GROUP BY 1 ORDER BY 1`,
    [privadaId, desde, hasta, tz],
  );
  return filas.map((f) => ({ fecha: f.fecha, centavos: Number(f.centavos) }));
}

/**
 * Spec 037 (R-3): los tickets que cuentan en el día local (spec 043: también los anulados que conservan su cobro) con su titular y los meses y conceptos de sus renglones, por folio. Es la ÚNICA
 * lectura del día para Ingresos, tabla por hora y clientes (antes `productividadDelDia` leía dos veces): cuadran entre sí aunque entre un
 * cobro mientras se arma el reporte. El importe sale del ticket, nunca de sumar renglones (descuento, ajuste e IVA viven en el ticket).
 * `ticket_renglones` se lee por `privada_id` + `ticket_id`: lo cubre el índice `renglones_ticket` (migración 1797278800000). Sin él el plan
 * recorría la tabla entera, aunque el día tuviera pocos tickets (413 ms contra 9.8 ms medidos con datos sintéticos).
 */
export async function ticketsDelDia(m: EntityManager, privadaId: string, tz: string, dia: Fecha): Promise<TicketDelDiaCrudo[]> {
  const filas: {
    folio: string; hora: string; titular_id: string; titular: string | null; metodo: Metodo; entro: string; total: string; saldo: string; sustituye: string | null; anulado: boolean;
    rangos: { desde: string; hasta: string }[]; conceptos: TicketDelDiaCrudo['conceptos'];
  }[] = await m.query(
    `WITH t AS (SELECT id, folio, creado_en, titular_id, metodo, total_centavos, saldo_aplicado_centavos, ${ENTRO()} AS entro, estado = 'anulado' AS anulado,
                       CASE WHEN saldo_aplicado_centavos > 0 THEN (SELECT k.folio FROM tickets k WHERE k.privada_id = $1 AND k.id = tickets.sustituye_ticket_id) END AS sustituye
                FROM tickets WHERE privada_id = $1 AND ${EN_INGRESOS()} AND ${ENTRE_DIAS})
     SELECT t.folio, to_char(t.creado_en AT TIME ZONE $4, 'HH24:MI') AS hora, t.titular_id, ti.nombre AS titular, t.metodo, t.entro::text AS entro, t.total_centavos::text AS total, t.saldo_aplicado_centavos::text AS saldo, t.sustituye, t.anulado,
            coalesce(jsonb_agg(DISTINCT jsonb_build_object('desde', to_char(r.desde_mes, 'YYYY-MM'), 'hasta', to_char(r.hasta_mes, 'YYYY-MM')))
                       FILTER (WHERE r.desde_mes IS NOT NULL AND r.hasta_mes IS NOT NULL), '[]'::jsonb) AS rangos,
            coalesce(array_agg(DISTINCT r.tipo) FILTER (WHERE r.tipo IN ('nuevo_tag', 'porta_tag', 'reposicion')), '{}') AS conceptos
     FROM t LEFT JOIN titulares ti ON ti.id = t.titular_id
          LEFT JOIN ticket_renglones r ON r.privada_id = $1 AND r.ticket_id = t.id
     GROUP BY t.id, t.folio, t.creado_en, t.titular_id, ti.nombre, t.metodo, t.total_centavos, t.saldo_aplicado_centavos, t.entro, t.sustituye, t.anulado
     ORDER BY t.folio`,
    [privadaId, dia, dia, tz],
  );
  return filas.map((f) => ({
    folio: Number(f.folio), hora: f.hora, titularId: f.titular_id, titularNombre: f.titular ?? '', rangos: f.rangos, conceptos: f.conceptos, metodo: f.metodo, totalCentavos: Number(f.entro),
    ticketCentavos: Number(f.total), saldoAplicadoCentavos: Number(f.saldo), sustituyeFolio: f.sustituye === null ? null : Number(f.sustituye), anulado: f.anulado,
  }));
}

/** `instante` ISO sortable (UTC, microsegundos) y el día y la hora locales de una columna `timestamptz`. */
const instante = (col: string) => `to_char(${col} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') AS instante, to_char(${col} AT TIME ZONE $4, 'YYYY-MM-DD') AS fecha_ajuste, to_char(${col} AT TIME ZONE $4, 'HH24:MI') AS hora_ajuste`;

interface FilaAjuste { instante: string; fecha_ajuste: string; hora_ajuste: string; fecha_operacion: string; anterior: string; nuevo: string; motivo: string | null; folio?: string }

/**
 * Spec 037 (R-5, T-0 §3): ajustes y cancelaciones entre `mtdDesde` y `dia`. Entra el que se hizo en ese rango o el que es sobre una
 * operación de ese rango (el reporte de un día pasado explica lo que se anuló después). Tres fuentes: tickets anulados (total → 0, o
 * → lo que no se devolvió al anular si conserva su cobro, spec 043),
 * gastos cancelados (monto → 0) y ajustes del saldo a continuar de un corte (de la bitácora: `cierres_caja` solo guarda el último).
 * Spec 057: y una cuarta, las correcciones de un corte cerrado, cada una con el saldo de antes y el que dejó.
 * NO entran los reembolsos por suspensión ni las devoluciones en línea (ya están en «Reembolsos del día» y en la fila de Resultados).
 */
export async function ajustesDelMes(m: EntityManager, privadaId: string, tz: string, mtdDesde: Fecha, dia: Fecha): Promise<AjusteCrudo[]> {
  const params = [privadaId, mtdDesde, dia, tz];
  const ajusteTicket = 'coalesce(anulado_en, actualizado_en)';
  const tickets: FilaAjuste[] = await m.query(
    `SELECT folio::text AS folio, ((creado_en AT TIME ZONE $4)::date)::text AS fecha_operacion, ${instante(ajusteTicket)},
            total_centavos::text AS anterior, anulado_motivo AS motivo,
            (CASE WHEN conserva_cobro THEN total_centavos - coalesce((SELECT d.monto_centavos FROM devoluciones_ticket d WHERE d.ticket_id = tickets.id AND d.tipo = 'anulacion'), 0) ELSE 0 END)::text AS nuevo
     FROM tickets WHERE privada_id = $1 AND estado = 'anulado' AND (${entreDias('creado_en')} OR ${entreDias(ajusteTicket)})`,
    params,
  );
  const gastos: FilaAjuste[] = await m.query(
    `SELECT folio::text AS folio, ((creado_en AT TIME ZONE $4)::date)::text AS fecha_operacion, ${instante('cancelado_en')},
            monto_centavos::text AS anterior, '0' AS nuevo, cancelado_motivo AS motivo
     FROM gastos WHERE privada_id = $1 AND estado = 'cancelado' AND cancelado_en IS NOT NULL AND (${entreDias('creado_en')} OR ${entreDias('cancelado_en')})`,
    params,
  );
  const saldos: FilaAjuste[] = await m.query(
    `SELECT c.fecha::text AS fecha_operacion, ${instante('b.en')},
            (b.antes->>'saldoAContinuar')::bigint::text AS anterior, (b.despues->>'saldoAContinuar')::bigint::text AS nuevo, b.motivo
     FROM bitacora b JOIN cierres_caja c ON c.id::text = b.entidad_id
     WHERE b.privada_id = $1 AND c.privada_id = $1 AND b.entidad = 'cierre' AND b.accion = 'ajustar_saldo'
       AND ((c.fecha >= CAST($2 AS date) AND c.fecha <= CAST($3 AS date)) OR ${entreDias('b.en')})`,
    params,
  );
  const correcciones: FilaAjuste[] = await m.query(
    `SELECT c.fecha::text AS fecha_operacion, ${instante('x.creado_en')}, (x.antes->>'saldoAContinuarCentavos')::bigint::text AS anterior,
            ((x.antes->>'saldoAContinuarCentavos')::bigint + x.monto_centavos)::text AS nuevo, x.motivo
     FROM cierres_correcciones x JOIN cierres_caja c ON c.privada_id = x.privada_id AND c.id = x.cierre_id
     WHERE x.privada_id = $1 AND ((c.fecha >= CAST($2 AS date) AND c.fecha <= CAST($3 AS date)) OR ${entreDias('x.creado_en')})`,
    params,
  );
  const armar = (tipo: AjusteCrudo['tipo'], f: FilaAjuste): AjusteCrudo => ({
    tipo,
    folio: f.folio === undefined ? null : Number(f.folio),
    fechaOperacion: f.fecha_operacion,
    fechaAjuste: f.fecha_ajuste,
    horaAjuste: f.hora_ajuste,
    anteriorCentavos: Number(f.anterior),
    nuevoCentavos: Number(f.nuevo),
    diferenciaCentavos: Number(f.nuevo) - Number(f.anterior),
    motivo: f.motivo,
    instante: f.instante,
  });
  return [...tickets.map((f) => armar('ticket_anulado', f)), ...gastos.map((f) => armar('gasto_cancelado', f)), ...saldos.map((f) => armar('saldo_ajustado', f)), ...correcciones.map((f) => armar('saldo_corregido', f))];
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
