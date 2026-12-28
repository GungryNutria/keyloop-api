import type { EntityManager } from 'typeorm';
import { type HistorialPagos, unirHistorial } from '../../core/historial-pagos';
import { type Fecha, type Mes, normalizarMes } from '../../core/meses';
import type { FilaProyeccion, MontosPorMetodo, TicketIngreso, TipoRenglonSubtotal } from '../../core/proyeccion';
import type { EstadoAdmin, Metodo } from '../../core/tipos';
import { CUENTA, ENTRO } from '../cierres/dinero-ticket';
import { arranquePrivada } from '../importacion/historial-pagos';
import { ingresosPorDia } from '../reportes/consultas';

/**
 * Lecturas de la proyección (spec 014, T-1b). Corren con el `EntityManager` de la petición (RLS). Ventanas semiabiertas
 * `[desde, hasta)` en días locales con la zona aplicada a los límites (R-10, como `cierres/movimientos.ts`), para usar
 * `tickets_creado`. Solo leen: la proyección no escribe `tags`, `unidades` ni tickets (B-1, B-2).
 */

/** `t.creado_en` en `[$2, $3)` (días locales) en la zona `$4`. */
const VENTANA = 't.creado_en >= (CAST($2 AS date)::timestamp AT TIME ZONE $4) AND t.creado_en < (CAST($3 AS date)::timestamp AT TIME ZONE $4)';

/** Una fila de la proyección con lo que la matriz muestra (R-2). */
export interface FilaLeida extends FilaProyeccion {
  /** Número de TAG o clave de la casa. */
  clave: string;
  unidad: string | null;
}

const aMes = (fecha: string | null): Mes | null => (fecha === null ? null : normalizarMes(fecha));

/**
 * Spec 019: suspendido al inicio de M. `$2` es `inicioPeriodo(M, D)`, así que con día 1 su periodo es M: la misma regla que
 * `core/suspendido#suspendidoVigente(desde, inicio, D)` (desde es día 1 y M empieza el día D de su mes).
 */
const SUSPENDIDO_EN_M = (columna: string): string => `suspendido_vigente(${columna}, CAST($2 AS date), 1)`;

/**
 * `por_tag`: un TAG de titular residente por fila (R-2; varias tarjetas o domicilios = varias filas). Pagado al inicio de M (D-1):
 * el `pagado_hasta_anterior` del primer renglón `mensual|anual` de un ticket vigente en la ventana de M (aunque sea nulo: era su
 * primer pago) o, si no pagó en M, el `pagado_hasta` actual. Solo la asignación actual de cada número (spec 041).
 */
export async function filasPorTag(m: EntityManager, privadaId: string, inicio: Fecha, fin: Fecha, tz: string): Promise<FilaLeida[]> {
  const filas: { id: string; clave: string; unidad: string | null; estado_admin: EstadoAdmin; sin_cobro: boolean; suspendido: boolean; pagado_inicio: string | null }[] = await m.query(
    `SELECT g.id, g.numero AS clave, u.clave AS unidad, g.estado_admin, g.sin_cobro, ${SUSPENDIDO_EN_M('g.suspendido_desde')} AS suspendido,
       (CASE WHEN v.tag_id IS NOT NULL THEN v.anterior ELSE g.pagado_hasta END)::text AS pagado_inicio
     FROM tags g
     JOIN titulares ti ON ti.id = g.titular_id AND ti.tipo = 'residente'
     LEFT JOIN unidades u ON u.id = coalesce(g.unidad_id, ti.unidad_id)
     LEFT JOIN (
       SELECT DISTINCT ON (r.tag_id) r.tag_id, r.pagado_hasta_anterior AS anterior
       FROM ticket_renglones r JOIN tickets t ON t.id = r.ticket_id
       WHERE t.privada_id = $1 AND r.privada_id = $1 AND t.estado = 'vigente' AND r.tipo IN ('mensual', 'anual') AND r.tag_id IS NOT NULL AND ${VENTANA}
       ORDER BY r.tag_id, t.creado_en, t.folio
     ) v ON v.tag_id = g.id
     WHERE g.privada_id = $1 AND g.asignacion_actual
     ORDER BY g.numero`,
    [privadaId, inicio, fin, tz],
  );
  return filas.map((f) => ({ id: f.id, clave: f.clave, unidad: f.unidad, estadoAdmin: f.estado_admin, sinCobro: f.sin_cobro, suspendido: f.suspendido, pagadoInicio: aMes(f.pagado_inicio) }));
}

/**
 * `por_unidad` (D-8): una fila por casa con TAGs que cubre su cuota (la regla de `CUBIERTOS`/`cubiertoPorCasa`: titular residente
 * activo con casa, TAG no cancelado y con cobro). Entra si alguno está `activo`; si no, se informa como `pendiente_activar` (spec
 * 017: ya no hay `sacado`, así que `excluidos.sacado` queda en 0). Pagado al inicio de M: el `pagado_hasta_anterior` del primer renglón `cuota_unidad` vigente en la ventana o el
 * `unidades.pagado_hasta` actual.
 */
export async function filasPorCasa(m: EntityManager, privadaId: string, inicio: Fecha, fin: Fecha, tz: string): Promise<FilaLeida[]> {
  const filas: { id: string; clave: string; estado_admin: EstadoAdmin; suspendido: boolean; pagado_inicio: string | null }[] = await m.query(
    `SELECT u.id, u.clave, ${SUSPENDIDO_EN_M('u.suspendida_desde')} AS suspendido,
       CASE WHEN bool_or(g.estado_admin = 'activo') THEN 'activo' ELSE 'pendiente_activar' END AS estado_admin,
       (CASE WHEN v.unidad_id IS NOT NULL THEN v.anterior ELSE u.pagado_hasta END)::text AS pagado_inicio
     FROM unidades u
     JOIN titulares ti ON ti.unidad_id = u.id AND ti.privada_id = $1 AND ti.tipo = 'residente' AND ti.estado = 'activo'
     JOIN tags g ON g.titular_id = ti.id AND g.privada_id = $1 AND g.estado_admin <> 'cancelado' AND NOT g.sin_cobro
     LEFT JOIN (
       SELECT DISTINCT ON (r.unidad_id) r.unidad_id, r.pagado_hasta_anterior AS anterior
       FROM ticket_renglones r JOIN tickets t ON t.id = r.ticket_id
       WHERE t.privada_id = $1 AND r.privada_id = $1 AND t.estado = 'vigente' AND r.tipo = 'cuota_unidad' AND ${VENTANA}
       ORDER BY r.unidad_id, t.creado_en, t.folio
     ) v ON v.unidad_id = u.id
     WHERE u.privada_id = $1
     GROUP BY u.id, u.clave, u.pagado_hasta, u.suspendida_desde, v.unidad_id, v.anterior
     ORDER BY u.clave`,
    [privadaId, inicio, fin, tz],
  );
  return filas.map((f) => ({ id: f.id, clave: f.clave, unidad: f.clave, estadoAdmin: f.estado_admin, sinCobro: false, suspendido: f.suspendido, pagadoInicio: aMes(f.pagado_inicio) }));
}

/**
 * Serie por casa para `por_unidad` (D-8, D-27): `pagosPorPeriodo` (015) excluye `cuota_unidad` a propósito (su D-6), así que la
 * casa tiene su propia lectura: renglones `cuota_unidad` de tickets vigentes por `periodoDe(fecha local, D)`, con el id de la
 * casa en `tagId` (el mismo id que su fila). Solo hay `cuota_unidad` desde el cambio a `por_unidad`: la serie empieza ahí.
 * Sin historial importado (es por TAG) ni importes.
 */
export async function seriePorCasa(m: EntityManager, privadaId: string): Promise<HistorialPagos> {
  const { arranque, diaInicio, zonaHoraria } = await arranquePrivada(m, privadaId);
  const renglones: { unidad_id: string; fecha: string; meses: number }[] = await m.query(
    `SELECT r.unidad_id, (t.creado_en AT TIME ZONE $2)::date::text AS fecha, r.meses_cubiertos AS meses
     FROM ticket_renglones r JOIN tickets t ON t.id = r.ticket_id
     WHERE t.privada_id = $1 AND r.privada_id = $1 AND t.estado = 'vigente' AND r.tipo = 'cuota_unidad' AND r.unidad_id IS NOT NULL AND r.meses_cubiertos > 0`,
    [privadaId, zonaHoraria],
  );
  return unirHistorial(arranque, [], renglones.map((f) => ({ tagId: f.unidad_id, fechaLocal: f.fecha, meses: Number(f.meses) })), diaInicio);
}

/**
 * Tickets vigentes de titulares residentes en `[desde, hasta)` con sus renglones de subtotal, para Y (D-2, Q7; `servicioNeto`).
 * Y solo lee tickets (nunca el historial importado, AGENTS.md).
 */
export async function ticketsIngreso(m: EntityManager, privadaId: string, tz: string, desde: Fecha, hasta: Fecha): Promise<{ fecha: Fecha; ticket: TicketIngreso }[]> {
  const filas: {
    fecha: string;
    ajuste: string;
    descuento: string;
    detalle: { alcance: 'total' } | { alcance: 'tags'; tags: { tagId: string; centavos: number }[] } | null;
    renglones: { tipo: TipoRenglonSubtotal; tagId: string | null; importe: number }[];
  }[] = await m.query(
    `SELECT (t.creado_en AT TIME ZONE $4)::date::text AS fecha, t.ajuste_centavos::text AS ajuste, t.descuento_centavos::text AS descuento,
       t.descuento_detalle AS detalle,
       json_agg(json_build_object('tipo', r.tipo, 'tagId', r.tag_id, 'importe', r.importe_centavos)) AS renglones
     FROM tickets t
     JOIN titulares ti ON ti.id = t.titular_id AND ti.tipo = 'residente'
     JOIN ticket_renglones r ON r.ticket_id = t.id AND r.privada_id = $1 AND r.tipo IN ('mensual', 'anual', 'ciclo', 'cuota_unidad')
     WHERE t.privada_id = $1 AND t.estado = 'vigente' AND ${VENTANA}
     GROUP BY t.id`,
    [privadaId, desde, hasta, tz],
  );
  return filas.map((f) => ({
    fecha: f.fecha,
    ticket: {
      ajusteCentavos: Number(f.ajuste),
      descuentoCentavos: Number(f.descuento),
      descuentoPorTag: f.detalle?.alcance === 'tags' ? f.detalle.tags : null,
      renglones: f.renglones.map((r) => ({ tipo: r.tipo, tagId: r.tagId, importeCentavos: Number(r.importe) })),
    },
  }));
}

/**
 * Spec 025 (T-4): renglones `anual` de tickets vigentes de residentes en `[desde, hasta)` y cuántos se cobraron en línea (SPEI o tarjeta del
 * portal: siempre 12 meses y sin promo). Cuenta renglones, no tickets: cada uno es la anualidad de un TAG. Solo el método del ticket:
 * el cargo por servicio no se lee.
 */
export async function anualidadesPorMetodo(m: EntityManager, privadaId: string, tz: string, desde: Fecha, hasta: Fecha): Promise<{ enLinea: number; total: number }> {
  const [f]: { en_linea: number; total: number }[] = await m.query(
    `SELECT (count(*) FILTER (WHERE t.metodo = 'en_linea'))::int AS en_linea, count(*)::int AS total
     FROM tickets t
     JOIN titulares ti ON ti.id = t.titular_id AND ti.tipo = 'residente'
     JOIN ticket_renglones r ON r.ticket_id = t.id AND r.privada_id = $1 AND r.tipo = 'anual'
     WHERE t.privada_id = $1 AND t.estado = 'vigente' AND ${VENTANA}`,
    [privadaId, desde, hasta, tz],
  );
  return { enLinea: f.en_linea, total: f.total };
}

/**
 * Spec 043: lo devuelto por tickets anulados, con el método y el día del COBRO del que salió (no con los que se entregó: un cobro en tarjeta
 * devuelto por transferencia deja de contar en tarjeta). Lo que no cabe en lo que entró con el anulado venía de su saldo: se descuenta del
 * ticket al que sustituyó, y así hacia atrás.
 */
async function devueltoPorCobro(m: EntityManager, privadaId: string, tz: string, hasta: Fecha): Promise<{ fecha: Fecha; metodo: Metodo; centavos: number }[]> {
  const filas: { id: string; ticket_id: string; monto: string; fecha: string; metodo: Metodo; entro: string }[] = await m.query(
    `WITH RECURSIVE origen AS (
       SELECT d.id, d.creado_en, d.monto_centavos AS monto, d.ticket_id, 0 AS nivel FROM devoluciones_ticket d
       WHERE d.privada_id = $1 AND d.creado_en < (($2::date + 1)::timestamp AT TIME ZONE $3)
       UNION ALL
       SELECT o.id, o.creado_en, o.monto, t.sustituye_ticket_id, o.nivel + 1 FROM origen o JOIN tickets t ON t.id = o.ticket_id WHERE t.sustituye_ticket_id IS NOT NULL
     )
     SELECT o.id, o.ticket_id, o.monto::text AS monto, ((t.creado_en AT TIME ZONE $3)::date)::text AS fecha, t.metodo, ${ENTRO('t.')}::text AS entro
     FROM origen o JOIN tickets t ON t.id = o.ticket_id WHERE ${CUENTA('t.')} ORDER BY o.creado_en, o.id, o.nivel`,
    [privadaId, hasta, tz],
  );
  const porDevolver = new Map<string, number>();
  const queda = new Map<string, number>();
  const salidas: { fecha: Fecha; metodo: Metodo; centavos: number }[] = [];
  for (const f of filas) {
    const falta = porDevolver.get(f.id) ?? Number(f.monto);
    const hay = queda.get(f.ticket_id) ?? Number(f.entro);
    const centavos = Math.min(falta, hay);
    porDevolver.set(f.id, falta - centavos);
    queda.set(f.ticket_id, hay - centavos);
    if (centavos > 0) salidas.push({ fecha: f.fecha, metodo: f.metodo, centavos });
  }
  return salidas;
}

/**
 * Mezcla por método (R-5, Q4) con la misma consulta del reporte de cierre (012, `ingresosPorDia`: `total_centavos` de los tickets
 * que cuentan por día local y método) menos lo devuelto al anular (spec 043): del 1 de enero del año anterior a `fecha` (inclusive), separado en YTD y año anterior completo.
 */
export async function mezclaMetodos(m: EntityManager, privadaId: string, tz: string, fecha: Fecha): Promise<{ ytd: MontosPorMetodo; anioAnterior: MontosPorMetodo }> {
  const inicioAnio = `${fecha.slice(0, 4)}-01-01`;
  const ytd: MontosPorMetodo = {};
  const anioAnterior: MontosPorMetodo = {};
  for (const d of await ingresosPorDia(m, privadaId, tz, `${Number(fecha.slice(0, 4)) - 1}-01-01`, fecha)) {
    const destino = d.fecha < inicioAnio ? anioAnterior : ytd;
    destino[d.metodo] = (destino[d.metodo] ?? 0) + d.centavos;
  }
  for (const d of await devueltoPorCobro(m, privadaId, tz, fecha)) {
    const destino = d.fecha < inicioAnio ? anioAnterior : ytd;
    if (d.fecha >= `${Number(fecha.slice(0, 4)) - 1}-01-01` && d.fecha <= fecha) destino[d.metodo] = (destino[d.metodo] ?? 0) - d.centavos;
  }
  return { ytd, anioAnterior };
}
