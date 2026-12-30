import type { EntityManager } from 'typeorm';
import type { DiaSinCerrar, GastoDelCierre, MovimientoPosteriorEntrada, ReembolsoDelCierre, TicketDelCierre } from '../../core/cierre';
import { sumarDias, type Fecha } from '../../core/meses';
import type { Metodo } from '../../core/tipos';
import type { AnuladosSinAutorizacionDto, CierreDiaDto, ReembolsoDelDiaDto, SumaSinAutorizacionDto, TotalUsuarioSinAutorizacionDto } from './cierres.dto';
import { CUENTA, ENTRO } from './dinero-ticket';
import { PLAZO_SUSTITUCION_HORAS } from '../../core/saldo-anulacion';

/**
 * Consultas del dinero de un día local de la privada (spec 011, D-8), reutilizables por el reporte de cierre (012) y la 014.
 * - Día local (D-T2): la zona se aplica a los límites, no a la columna, para usar los índices `tickets_creado` y `gastos_creado`:
 *   `creado_en >= (dia::timestamp AT TIME ZONE tz) AND creado_en < ((dia + 1)::timestamp AT TIME ZONE tz)`.
 * - Un ticket cuenta lo que entró, vigente o anulado conservando su cobro (`dinero-ticket.ts`, spec 043); `en_espera` y `descartado` no son
 *   dinero cobrado (D-T3).
 * - Un gasto cuenta si `estado = 'registrado'`.
 * - Un reembolso (spec 019) o la devolución de un ticket anulado (spec 043) siempre cuenta, el día en que se registró: no se cancela. Solo el
 *   efectivo sale de la caja; no hay ninguno posterior al cierre (en un día cerrado es 409 `DIA_CERRADO`, con el candado compartido del cierre).
 * Corren con el `EntityManager` de la petición (contexto RLS); `tz` es `privadas.zona_horaria`.
 */

/** Spec 052: el saldo de un anulado se pierde 24 horas después de autorizar la anulación (`plazoParaSustituir`). */
const PLAZO = `interval '${PLAZO_SUSTITUCION_HORAS} hours'`;

/** Límites `[desde, hasta)` en `creado_en` para los días locales `desde`..`hasta` (inclusive), con `$2` = desde, `$3` = hasta, `$4` = tz. */
const ENTRE_DIAS = `creado_en >= (CAST($2 AS date)::timestamp AT TIME ZONE $4) AND creado_en < ((CAST($3 AS date) + 1)::timestamp AT TIME ZONE $4)`;

/** Un ticket del día con lo que entró (`totalCentavos`) y, si usó el saldo de un anulado (spec 043), de dónde venía lo demás. */
export interface TicketDelDia extends TicketDelCierre {
  /** El total del ticket: lo que entró más el saldo. */
  ticketCentavos: number;
  saldoAplicadoCentavos: number;
  sustituyeFolio: number | null;
}

/** Los tickets que cuentan en el día local, por folio (todos los métodos: el snapshot guarda el desglose). */
export async function ticketsDelDia(m: EntityManager, privadaId: string, tz: string, dia: Fecha): Promise<TicketDelDia[]> {
  const filas: { id: string; folio: string | null; metodo: Metodo; entro: string; total: string; saldo: string; sustituye: string | null }[] = await m.query(
    `SELECT id, folio, metodo, ${ENTRO()} AS entro, total_centavos AS total, saldo_aplicado_centavos AS saldo,
       CASE WHEN saldo_aplicado_centavos > 0 THEN (SELECT k.folio FROM tickets k WHERE k.privada_id = $1 AND k.id = tickets.sustituye_ticket_id) END AS sustituye
     FROM tickets
     WHERE privada_id = $1 AND ${CUENTA()} AND ${ENTRE_DIAS}
     ORDER BY folio NULLS LAST, id`,
    [privadaId, dia, dia, tz],
  );
  return filas.map((f) => ({
    id: f.id, folio: f.folio === null ? null : Number(f.folio), metodo: f.metodo, totalCentavos: Number(f.entro),
    ticketCentavos: Number(f.total), saldoAplicadoCentavos: Number(f.saldo), sustituyeFolio: f.sustituye === null ? null : Number(f.sustituye),
  }));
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
  /** `suspension` (spec 019), `anulacion` o `sobrante` (spec 043). */
  tipo: 'suspension' | 'anulacion' | 'sobrante';
  en: string;
  hora: string;
  titularNombre: string | null;
  autorizoPor: { id: string; nombre: string };
  ticketFolios: number[];
  /** Día local en que se cobró el ticket anulado; nulo en una suspensión. */
  ticketFecha: Fecha | null;
}

/**
 * El dinero que salió en el día local, por hora: reembolsos por suspensión (spec 019) y devoluciones de tickets anulados (spec 043), con lo
 * que muestra el corte (concepto, titular, quién aprobó y los folios).
 */
export async function reembolsosDelDia(m: EntityManager, privadaId: string, tz: string, dia: Fecha): Promise<ReembolsoDelDia[]> {
  const filas: {
    id: string; tipo: ReembolsoDelDia['tipo']; metodo: 'efectivo' | 'transferencia'; monto: string; ticket_ids: string[]; en: Date; hora: string; numero: string | null; clave: string | null;
    titular: string | null; autorizo_por: string; autorizo: string | null; folios: (string | null)[]; nuevo: string | null; ticket_fecha: string | null;
  }[] = await m.query(
    `WITH r AS (SELECT * FROM reembolsos WHERE privada_id = $1 AND ${ENTRE_DIAS}),
          d AS (SELECT * FROM devoluciones_ticket WHERE privada_id = $1 AND ${ENTRE_DIAS})
     SELECT r.id, 'suspension' AS tipo, r.metodo, r.monto_centavos AS monto, r.ticket_ids, r.creado_en AS en, to_char(r.creado_en AT TIME ZONE $4, 'HH24:MI') AS hora,
       g.numero, u.clave, t.nombre AS titular, r.autorizo_por, us.nombre AS autorizo,
       ARRAY(SELECT k.folio FROM tickets k WHERE k.id = ANY (r.ticket_ids) ORDER BY k.folio) AS folios, NULL::bigint AS nuevo, NULL::text AS ticket_fecha
     FROM r
     LEFT JOIN tags g ON g.id = r.tag_id
     LEFT JOIN titulares t ON t.id = g.titular_id
     LEFT JOIN unidades u ON u.id = r.unidad_id
     LEFT JOIN usuarios us ON us.id = r.autorizo_por
     UNION ALL
     SELECT d.id, d.tipo, d.metodo, d.monto_centavos, ARRAY[d.ticket_id], d.creado_en, to_char(d.creado_en AT TIME ZONE $4, 'HH24:MI'),
       NULL, NULL, t.nombre, d.autorizo_por, us.nombre, ARRAY[k.folio], n.folio, ((k.creado_en AT TIME ZONE $4)::date)::text
     FROM d
     JOIN tickets k ON k.id = d.ticket_id
     LEFT JOIN tickets n ON n.id = d.ticket_nuevo_id
     LEFT JOIN titulares t ON t.id = k.titular_id
     LEFT JOIN usuarios us ON us.id = d.autorizo_por
     ORDER BY en, id`,
    [privadaId, dia, dia, tz],
  );
  const concepto = (f: (typeof filas)[number]): string => {
    if (f.tipo === 'anulacion') return `Anulación del ticket ${f.folios[0]}`;
    if (f.tipo === 'sobrante') return `Sobrante del ticket ${f.folios[0]}, al cobrar el ${f.nuevo}`;
    return f.numero ? `Suspensión del TAG ${f.numero}` : `Suspensión de la casa ${f.clave ?? ''}`.trim();
  };
  return filas.map((f) => ({
    id: f.id, tipo: f.tipo, metodo: f.metodo, montoCentavos: Number(f.monto), ticketIds: f.ticket_ids, concepto: concepto(f),
    en: f.en.toISOString(), hora: f.hora, titularNombre: f.titular, autorizoPor: { id: f.autorizo_por, nombre: f.autorizo ?? '' },
    ticketFolios: f.folios.filter((x): x is string => x !== null).map(Number), ticketFecha: f.ticket_fecha,
  }));
}

/** Spec 043: el dinero de un ticket anulado que se quedó en la caja, el día en que se usó o se perdió. No se suma: ya contó cuando se cobró. */
export interface DineroRetenido {
  folio: number;
  /** Día local en que se cobró. */
  cobradoEl: Fecha;
  cobradoCentavos: number;
  /** Todo lo devuelto: al anular y el sobrante al cobrar de nuevo. */
  devueltoCentavos: number;
  quedoCentavos: number;
  destino: 'usado' | 'perdido';
  /** Solo en `usado`: el ticket que lo usó. */
  folioNuevo: number | null;
}

/**
 * Los saldos que se usaron ese día (en el ticket que sustituye al anulado) o que se perdieron ese día: 24 horas después de autorizar la
 * anulación sin que nadie los usara. Un saldo de $0 no sale.
 */
export async function dineroRetenidoDelDia(m: EntityManager, privadaId: string, tz: string, dia: Fecha): Promise<DineroRetenido[]> {
  const filas: { folio: string; cobrado_el: string; cobrado: string; devuelto: string; nuevo: string | null }[] = await m.query(
    `WITH casos AS (
       SELECT k.id, n.folio AS nuevo FROM tickets n JOIN tickets k ON k.privada_id = $1 AND k.id = n.sustituye_ticket_id
       WHERE n.privada_id = $1 AND n.saldo_aplicado_centavos > 0 AND n.creado_en >= (CAST($2 AS date)::timestamp AT TIME ZONE $4) AND n.creado_en < ((CAST($3 AS date) + 1)::timestamp AT TIME ZONE $4)
       UNION ALL
       SELECT k.id, NULL FROM tickets k
       WHERE k.privada_id = $1 AND k.conserva_cobro AND k.anulado_en >= (CAST($2 AS date)::timestamp AT TIME ZONE $4) - ${PLAZO} AND k.anulado_en < ((CAST($3 AS date) + 1)::timestamp AT TIME ZONE $4) - ${PLAZO}
         AND now() > k.anulado_en + ${PLAZO} AND NOT EXISTS (SELECT 1 FROM tickets n WHERE n.privada_id = $1 AND n.sustituye_ticket_id = k.id)
     )
     SELECT k.folio, ((k.creado_en AT TIME ZONE $4)::date)::text AS cobrado_el, k.total_centavos AS cobrado, coalesce(d.monto, 0) AS devuelto, c.nuevo
     FROM casos c JOIN tickets k ON k.id = c.id
     LEFT JOIN LATERAL (SELECT sum(x.monto_centavos) AS monto FROM devoluciones_ticket x WHERE x.ticket_id = k.id) d ON true
     WHERE k.total_centavos > coalesce(d.monto, 0)
     ORDER BY k.folio`,
    [privadaId, dia, dia, tz],
  );
  return filas.map((f) => ({
    folio: Number(f.folio), cobradoEl: f.cobrado_el, cobradoCentavos: Number(f.cobrado), devueltoCentavos: Number(f.devuelto),
    quedoCentavos: Number(f.cobrado) - Number(f.devuelto), destino: f.nuevo === null ? ('perdido' as const) : ('usado' as const), folioNuevo: f.nuevo === null ? null : Number(f.nuevo),
  }));
}

/**
 * Spec 052: «Anulados y cobrados de nuevo sin autorización» del día local en que se hicieron, por hora, con el total por usuario. No suma nada al
 * corte: el cobro nuevo ya está en los tickets del día (solo lo que entró) y lo que sobró, en las devoluciones (`sobrante`).
 */
export async function anuladosSinAutorizacionDelDia(m: EntityManager, privadaId: string, tz: string, dia: Fecha): Promise<AnuladosSinAutorizacionDto> {
  const filas: {
    id: string; folio: string; fecha: string; total: string; metodo: Metodo; en: Date; hora: string; usuario_id: string; usuario: string | null; motivo: string | null;
    nuevo_id: string; nuevo_folio: string; nuevo_total: string; nuevo_metodo: Metodo; devolucion: 'efectivo' | 'transferencia' | null;
  }[] = await m.query(
    `SELECT k.id, k.folio, ((k.creado_en AT TIME ZONE $4)::date)::text AS fecha, k.total_centavos AS total, k.metodo, k.anulado_en AS en,
       to_char(k.anulado_en AT TIME ZONE $4, 'HH24:MI') AS hora, k.anulado_por AS usuario_id, u.nombre AS usuario, k.anulado_motivo AS motivo,
       n.id AS nuevo_id, n.folio AS nuevo_folio, n.total_centavos AS nuevo_total, n.metodo AS nuevo_metodo, d.metodo AS devolucion
     FROM tickets k
     JOIN tickets n ON n.privada_id = $1 AND n.sustituye_ticket_id = k.id
     LEFT JOIN usuarios u ON u.id = k.anulado_por
     LEFT JOIN devoluciones_ticket d ON d.ticket_id = k.id AND d.tipo = 'sobrante'
     WHERE k.privada_id = $1 AND k.anulacion_sin_autorizacion
       AND k.anulado_en >= (CAST($2 AS date)::timestamp AT TIME ZONE $4) AND k.anulado_en < ((CAST($3 AS date) + 1)::timestamp AT TIME ZONE $4)
     ORDER BY k.anulado_en, k.folio`,
    [privadaId, dia, dia, tz],
  );
  const filasDto = filas.map((f) => {
    const diferenciaCentavos = Number(f.nuevo_total) - Number(f.total);
    return {
      en: f.en.toISOString(), hora: f.hora, usuario: { id: f.usuario_id, nombre: f.usuario ?? '' }, motivo: f.motivo ?? '',
      anulado: { ticketId: f.id, folio: Number(f.folio), dia: f.fecha, totalCentavos: Number(f.total), metodo: f.metodo },
      nuevo: { ticketId: f.nuevo_id, folio: Number(f.nuevo_folio), totalCentavos: Number(f.nuevo_total) },
      diferenciaCentavos,
      diferenciaMetodo: diferenciaCentavos > 0 ? (f.nuevo_metodo as 'efectivo' | 'tarjeta' | 'transferencia') : diferenciaCentavos < 0 ? f.devolucion : null,
    };
  });
  const sumar = (t: SumaSinAutorizacionDto, dif: number): SumaSinAutorizacionDto => ({
    veces: t.veces + 1, devueltoCentavos: t.devueltoCentavos + Math.max(0, -dif), cobradoCentavos: t.cobradoCentavos + Math.max(0, dif),
  });
  const cero = { veces: 0, devueltoCentavos: 0, cobradoCentavos: 0 };
  const porUsuario = new Map<string, TotalUsuarioSinAutorizacionDto>();
  let total: SumaSinAutorizacionDto = cero;
  for (const x of filasDto) {
    porUsuario.set(x.usuario.id, { usuario: x.usuario, ...sumar(porUsuario.get(x.usuario.id) ?? cero, x.diferenciaCentavos) });
    total = sumar(total, x.diferenciaCentavos);
  }
  return {
    filas: filasDto,
    porUsuario: [...porUsuario.values()].sort((a, b) => a.usuario.nombre.localeCompare(b.usuario.nombre) || a.usuario.id.localeCompare(b.usuario.id)),
    total,
  };
}

/**
 * Lo que entró en efectivo, gastos en efectivo y reembolsos y devoluciones en efectivo (specs 019 y 043) de cada día local entre `desde` y `hasta` (inclusive), para
 * el arrastre de los días sin cerrar (D-2). Solo salen los días con movimientos: un día sin dinero tiene neto 0 y no cambia el arrastre.
 */
export async function netosPorDia(m: EntityManager, privadaId: string, tz: string, desde: Fecha, hasta: Fecha): Promise<DiaSinCerrar[]> {
  if (desde > hasta) return [];
  const filas: { fecha: string; efectivo: string; gastos: string; reembolsos: string }[] = await m.query(
    `WITH t AS (
       SELECT ((creado_en AT TIME ZONE $4)::date)::text AS fecha, sum(${ENTRO()}) AS efectivo FROM tickets
       WHERE privada_id = $1 AND ${CUENTA()} AND metodo = 'efectivo' AND ${ENTRE_DIAS} GROUP BY 1
     ), g AS (
       SELECT ((creado_en AT TIME ZONE $4)::date)::text AS fecha, sum(monto_centavos) AS gastos FROM gastos
       WHERE privada_id = $1 AND estado = 'registrado' AND ${ENTRE_DIAS} GROUP BY 1
     ), r AS (
       SELECT fecha, sum(monto) AS reembolsos FROM (
         SELECT ((creado_en AT TIME ZONE $4)::date)::text AS fecha, monto_centavos AS monto FROM reembolsos WHERE privada_id = $1 AND metodo = 'efectivo' AND ${ENTRE_DIAS}
         UNION ALL
         SELECT ((creado_en AT TIME ZONE $4)::date)::text, monto_centavos FROM devoluciones_ticket WHERE privada_id = $1 AND metodo = 'efectivo' AND ${ENTRE_DIAS}
       ) x GROUP BY 1
     )
     SELECT fecha, coalesce(t.efectivo, 0)::text AS efectivo, coalesce(g.gastos, 0)::text AS gastos, coalesce(r.reembolsos, 0)::text AS reembolsos
     FROM t FULL JOIN g USING (fecha) FULL JOIN r USING (fecha) ORDER BY fecha`,
    [privadaId, desde, hasta, tz],
  );
  return filas.map((f) => ({
    fecha: f.fecha, efectivoCobrado: Number(f.efectivo), gastosEfectivo: Number(f.gastos), ...(Number(f.reembolsos) > 0 ? { reembolsosEfectivo: Number(f.reembolsos) } : {}),
  }));
}

/** Lo que movió la caja (cobros − gastos − devoluciones, en efectivo) después del día `despuesDe` y hasta `hasta`, inclusive. */
export async function netoEntre(m: EntityManager, privadaId: string, tz: string, despuesDe: Fecha, hasta: Fecha): Promise<number> {
  const dias = await netosPorDia(m, privadaId, tz, sumarDias(despuesDe, 1), hasta);
  return dias.reduce((s, d) => s + d.efectivoCobrado - d.gastosEfectivo - (d.reembolsosEfectivo ?? 0), 0);
}

/** Lo que un cierre guardó de su día (spec 054): solo columnas, nunca el snapshot `resumen` (un año serían cientos de jsonb). */
export interface CorteDelDia {
  fecha: Fecha;
  efectivoCobradoCentavos: number;
  gastosEfectivoCentavos: number;
  reembolsosEfectivoCentavos: number;
  retiroCentavos: number;
  /** Contado − esperado: negativo si faltó, positivo si sobró. */
  diferenciaCentavos: number;
  /** Spec 057: tiene al menos una corrección. */
  corregido: boolean;
  /** Spec 057: lo que cambió su saldo inicial por corregir el corte anterior; la diferencia al cerrar era `diferenciaCentavos` + esto. */
  saldoInicialCorreccionCentavos: number;
}

/** Los cierres de los días locales `desde`..`hasta` (inclusive), por fecha. Léelos antes que los tickets (ver `ReportesService.periodo`). */
export async function cortesPorDia(m: EntityManager, privadaId: string, desde: Fecha, hasta: Fecha): Promise<CorteDelDia[]> {
  const filas: { fecha: string; efectivo: string; gastos: string; reembolsos: string; retiro: string; diferencia: string; corregido: boolean; inicial: string }[] = await m.query(
    `SELECT fecha::text AS fecha, efectivo_cobrado_centavos AS efectivo, gastos_efectivo_centavos AS gastos, reembolsos_efectivo_centavos AS reembolsos,
            retiro_banco_centavos AS retiro, diferencia_centavos AS diferencia, saldo_inicial_correccion_centavos AS inicial,
            EXISTS (SELECT 1 FROM cierres_correcciones x WHERE x.privada_id = $1 AND x.cierre_id = cierres_caja.id) AS corregido
     FROM cierres_caja WHERE privada_id = $1 AND fecha >= CAST($2 AS date) AND fecha <= CAST($3 AS date)
     ORDER BY 1`,
    [privadaId, desde, hasta],
  );
  return filas.map((f) => ({
    fecha: f.fecha, efectivoCobradoCentavos: Number(f.efectivo), gastosEfectivoCentavos: Number(f.gastos), reembolsosEfectivoCentavos: Number(f.reembolsos),
    retiroCentavos: Number(f.retiro), diferenciaCentavos: Number(f.diferencia), corregido: f.corregido, saldoInicialCorreccionCentavos: Number(f.inicial),
  }));
}

/** El día del primer cierre de la privada (spec 054); nulo si nunca ha cerrado. Antes de él no hay días sin cerrar: el corte no arrastra nada. */
export async function primerCorte(m: EntityManager, privadaId: string): Promise<Fecha | null> {
  const [fila]: { fecha: string | null }[] = await m.query('SELECT min(fecha)::text AS fecha FROM cierres_caja WHERE privada_id = $1', [privadaId]);
  return fila.fecha;
}

export interface MovimientoPosteriorFila extends MovimientoPosteriorEntrada {
  /** Hora local del movimiento en la zona de la privada (HH:mm). */
  hora: string;
}

/**
 * Lo que cambió en la caja de un día cerrado después de congelar su snapshot (D-5, D-12, R-7). Compara contra los ids del snapshot
 * (no contra la hora del cierre): un cobro que se confirmó después de leer el snapshot es posterior aunque su `creado_en` sea anterior.
 * - `ticket_anulado`: un ticket del snapshot que ya no está vigente y no conserva su cobro (spec 043: los demás no cambian el día cerrado).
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
       SELECT id, folio, metodo, ${ENTRO()} AS entro, estado, conserva_cobro, creado_en, coalesce(anulado_en, actualizado_en) AS anulado_en, id = ANY ($5::uuid[]) AS en_snapshot
       FROM tickets WHERE privada_id = $1 AND estado IN ('vigente', 'anulado') AND total_centavos > 0 AND ${ENTRE_DIAS}
     )
     SELECT 'ticket_anulado' AS tipo, folio, metodo, entro AS monto, anulado_en AS en, to_char(anulado_en AT TIME ZONE $4, 'HH24:MI') AS hora
     FROM del_dia WHERE estado = 'anulado' AND NOT conserva_cobro AND (en_snapshot OR anulado_en > $6)
     UNION ALL
     SELECT 'ticket_cobrado', folio, metodo, entro, creado_en, to_char(creado_en AT TIME ZONE $4, 'HH24:MI')
     FROM del_dia WHERE NOT en_snapshot AND entro > 0 AND (estado = 'vigente' OR conserva_cobro OR anulado_en > $6)`,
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
export function reembolsosDto(xs: readonly ReembolsoDelDia[]): ReembolsoDelDiaDto[] {
  return xs.map((x) => ({
    id: x.id, tipo: x.tipo, en: x.en, hora: x.hora, concepto: x.concepto, titularNombre: x.titularNombre, autorizoPor: x.autorizoPor, metodo: x.metodo, montoCentavos: x.montoCentavos, ticketFolios: x.ticketFolios, ticketFecha: x.ticketFecha,
  }));
}

/** Spec 043: los tickets del día que usaron el saldo de un anulado, para la nota «cuenta solo lo que entró». */
export function ticketsConSaldo(tickets: readonly TicketDelDia[]): CierreDiaDto['ticketsConSaldo'] {
  return tickets.filter((t) => t.saldoAplicadoCentavos > 0).map((t) => ({
    folio: t.folio as number, metodo: t.metodo, entroCentavos: t.totalCentavos, totalCentavos: t.ticketCentavos, saldoCentavos: t.saldoAplicadoCentavos, sustituyeFolio: t.sustituyeFolio as number,
  }));
}
