import { type AdeudoPrevio, pagadoHastaAlReanudar } from './conversion';
import type { EstadoCobranza, Suspension } from './tipos';
import { compararMeses, diferenciaMeses, Fecha, Mes, normalizarMes, periodoDe, siguienteMes, sumarMeses } from './meses';

/*
 * Suspender (spec 019). "Suspendido" es una pausa del cobro pedida por un supervisor o administrador: no es la etiqueta
 * `suspension = 'SUSPENDIDO'` de la spec 017 (primer corte sin pagar), que no cambia. Se guarda `suspendido_desde` (TAG) o
 * `suspendida_desde` (casa): una etiqueta de periodo "AAAA-MM" en su día 1, que se normaliza con `normalizarMes` y nunca con
 * `periodoDe` (ya es un periodo).
 */

/**
 * La suspensión está vigente si ya empezó: `desde` ≤ el periodo en curso. Se calcula al leer, sin cron. La función SQL
 * `suspendido_vigente(desde, hoy, dia)` (migración 1797275900000) es la misma regla: si cambia una, cambia la otra
 * (`test/suspendido-vigente.e2e-spec.ts` las compara).
 */
export function suspendidoVigente(desde: Mes | Fecha | null, hoy: Fecha, diaInicio: number): boolean {
  return desde !== null && compararMeses(normalizarMes(desde), periodoDe(hoy, diaInicio)) <= 0;
}

/**
 * Reanudación vigente (decisión del Chief del 2026-12-18): reanudar es una reactivación, así que el periodo en que se reanudó se
 * trata como dentro de la ventana de pago aunque ya haya pasado el corte, mientras siga corriendo ese periodo y solo deba ese
 * periodo (P = R − 1). `reanudado` es la etiqueta del periodo de la reanudación (`tags.reanudado_periodo`,
 * `unidades.reanudada_periodo`). La función SQL `reanudado_vigente(reanudado, pagado, hoy, dia)` es la misma regla
 * (`test/suspendido-vigente.e2e-spec.ts` las compara). `estado_cobranza` no cambia: esto es una capa encima.
 */
export function reanudadoVigente(reanudado: Mes | Fecha | null, pagadoHasta: Mes | Fecha | null, hoy: Fecha, diaInicio: number): boolean {
  if (reanudado === null || pagadoHasta === null) return false;
  const r = normalizarMes(reanudado);
  return r === periodoDe(hoy, diaInicio) && normalizarMes(pagadoHasta) === sumarMeses(r, -1);
}

/** El estado de cobranza con la reanudación vigente: SUSPENDER pasa a MOROSO (la ventana de pago, sigue en la carga). */
export function estadoConReanudacion(estado: EstadoCobranza, reanudado: boolean): EstadoCobranza {
  return reanudado && estado === 'SUSPENDER' ? 'MOROSO' : estado;
}

/** La etiqueta de SUSPENDER (spec 017) con la reanudación vigente: nula, porque ya no está en SUSPENDER. */
export function suspensionConReanudacion(etiqueta: Suspension | null, reanudado: boolean): Suspension | null {
  return reanudado ? null : etiqueta;
}

/** Lo que debía al suspenderse (de P+1 a S0−1): se conserva al reanudar. Nulo si nunca pagó o si no debía nada. */
export function adeudoAlSuspender(pagadoHasta: Mes | Fecha | null, desde: Mes | Fecha): AdeudoPrevio | null {
  if (pagadoHasta === null) return null;
  const inicio = siguienteMes(normalizarMes(pagadoHasta));
  const fin = sumarMeses(normalizarMes(desde), -1);
  const meses = diferenciaMeses(inicio, fin) + 1;
  return meses > 0 ? { desde: inicio, hasta: fin, meses } : null;
}

/**
 * Spec 036, M1 · LA regla de qué pasa con el pagado hasta al reanudar (la usan la ficha, la propuesta, el ticket, `POST …/reanudar`,
 * `POST …/estado` y cancelar o dar de baja un suspendido). `desde` es S0 y `periodoHoy` es H.
 * - Cubierto (`sinCobro`): el titular no es escolar, regresa en el mismo periodo en que lo suspendieron (H = S0) y P ≥ S0. Ese mes ya
 *   está pagado y el sistema nunca lo reembolsa (el reembolso sugerido cubre solo de H en adelante), así que se reactiva sin ticket y
 *   P' = S0. Lo pagado por adelantado (P > S0) se pierde: los meses de después se cobran desde S0 + 1, como se decidió el 2026-12-18.
 * - Cualquier otro caso (otro mes, P < S0, nunca pagó, escolar): `pagadoHastaAlReanudar`, como hasta ahora; se cobra.
 * No se leen solicitudes ni reembolsos: con o sin reembolso, el mismo mes da P' = S0.
 */
export interface PagadoAlReanudar {
  pagadoHasta: Mes;
  sinCobro: boolean;
}

export function pagadoAlReanudar(pagadoHasta: Mes | Fecha | null, desde: Mes | Fecha, periodoHoy: Mes | Fecha, tipoTitular: string): PagadoAlReanudar {
  const s0 = normalizarMes(desde);
  const cubierto = tipoTitular !== 'escolar' && pagadoHasta !== null && normalizarMes(periodoHoy) === s0 && compararMeses(normalizarMes(pagadoHasta), s0) >= 0;
  return cubierto ? { pagadoHasta: s0, sinCobro: true } : { pagadoHasta: pagadoHastaAlReanudar(pagadoHasta, desde, periodoHoy), sinCobro: false };
}

export interface VistaSuspendido {
  /** S0, "AAAA-MM". */
  desde: Mes;
  vigente: boolean;
  adeudoPrevio: AdeudoPrevio | null;
  /** Spec 036 (M1): el pagado hasta actual (AAAA-MM; nulo si nunca pagó). Con `pagadoAlReanudar`, lo que pase de ahí se pierde al reanudar. */
  pagadoHasta: Mes | null;
  /** Spec 036 (M1): con valor, hoy se reactiva sin cobrar y queda pagado hasta ese mes (S0); nulo, se cobra. Informativo: al reanudar se recalcula. */
  pagadoAlReanudar?: Mes | null;
}

/** El bloque `suspendido` de las vistas de TAG y casa; nulo si no está suspendido. */
export function vistaSuspendido(desde: Mes | Fecha | null, pagadoHasta: Mes | Fecha | null, hoy: Fecha, diaInicio: number, tipoTitular: string): VistaSuspendido | null {
  if (desde === null) return null;
  const r = pagadoAlReanudar(pagadoHasta, desde, periodoDe(hoy, diaInicio), tipoTitular);
  return {
    desde: normalizarMes(desde), vigente: suspendidoVigente(desde, hoy, diaInicio), adeudoPrevio: adeudoAlSuspender(pagadoHasta, desde),
    pagadoHasta: pagadoHasta === null ? null : normalizarMes(pagadoHasta), pagadoAlReanudar: r.sinCobro ? r.pagadoHasta : null,
  };
}

/** Acción de suspensión sobre un TAG o una casa. */
export type AccionSuspension = 'suspender' | 'reanudar';

export interface SolicitudSuspension {
  accion: AccionSuspension;
  motivo: string | null | undefined;
  /** `desde` del cuerpo ("AAAA-MM"), si vino. */
  desdePedido: string | undefined;
  /** H: periodo en curso. */
  periodoHoy: Mes;
  /** Lo guardado: `suspendido_desde` o `suspendida_desde`. */
  desdeActual: Mes | Fecha | null;
  /** P: pagado hasta del TAG o de la casa (nulo si nunca pagó). */
  pagadoHasta: Mes | Fecha | null;
  /** Estado de cobranza de hoy (con `estadoConReanudacion`). */
  estadoCobranza: EstadoCobranza;
}

export interface RechazoSuspension {
  estado: 400 | 422;
  codigo: 'VALIDACION' | 'MOTIVO_REQUERIDO' | 'TRANSICION_INVALIDA' | 'TIENE_ADEUDO';
  mensaje: string;
}

/**
 * Tiene adeudo para suspender (reglas del Chief del 2026-12-18, "no puedes suspender si debe"): debe meses anteriores al periodo
 * en curso H (P < H − 1), o ya pasó el corte de H sin pagarlo (`estadoCobranza` SUSPENDER). Deber solo H dentro de la ventana
 * D + 1 .. D + N sí permite suspender. Sin pagado hasta también cuenta: es SIN_PAGO (fuera de la carga), y en Keyloop un TAG con
 * cobro siempre nace pagado por su ticket de alta, así que P nulo es un importado o una casa que nunca pagó; ante la duda se rechaza.
 */
export function tieneAdeudo(pagadoHasta: Mes | Fecha | null, periodoHoy: Mes, estado: EstadoCobranza): boolean {
  return pagadoHasta === null || estado === 'SUSPENDER' || compararMeses(normalizarMes(pagadoHasta), sumarMeses(periodoHoy, -1)) < 0;
}

/**
 * Reglas comunes de suspender y reanudar, en este orden: motivo, `desde` (decisión del Chief, P2: se suspende en el momento, así
 * que solo se admite el periodo en curso; cualquier otro valor es 400), la transición (no se suspende dos veces ni se reanuda lo
 * que no está suspendido) y, al suspender, que no deba meses anteriores a H (`tieneAdeudo`, 422 `TIENE_ADEUDO`). Nulo si procede.
 * Las reglas propias del TAG (estado administrativo, cubierto por la casa) van aparte.
 */
export function rechazoSuspension(s: SolicitudSuspension): RechazoSuspension | null {
  if (typeof s.motivo !== 'string' || s.motivo.trim() === '') return { estado: 422, codigo: 'MOTIVO_REQUERIDO', mensaje: 'El cambio de estado necesita un motivo.' };
  if (s.accion === 'suspender' && s.desdePedido !== undefined && s.desdePedido !== s.periodoHoy) {
    return { estado: 400, codigo: 'VALIDACION', mensaje: `La suspensión empieza en el periodo en curso (${s.periodoHoy}).` };
  }
  if (s.accion === 'suspender' && s.desdeActual !== null) return { estado: 422, codigo: 'TRANSICION_INVALIDA', mensaje: 'Ya está suspendido.' };
  if (s.accion === 'reanudar' && s.desdeActual === null) return { estado: 422, codigo: 'TRANSICION_INVALIDA', mensaje: 'No está suspendido: no hay qué reanudar.' };
  if (s.accion === 'suspender' && tieneAdeudo(s.pagadoHasta, s.periodoHoy, s.estadoCobranza)) {
    return { estado: 422, codigo: 'TIENE_ADEUDO', mensaje: 'Tiene adeudo vencido: se suspende cuando esté al corriente.' };
  }
  return null;
}

/**
 * Reanudar al cobrar (spec 036): el ticket que paga un TAG o una casa suspendidos los reactiva. `desde` es S0 (el periodo en que se
 * suspendió), `pagadoHasta` el que tenía suspendido (nulo si nunca pagó), `adeudoPrevio` lo que debía al suspenderse y se conserva, y
 * `pagadoHastaRecalculado` el pagado hasta con el que se calcula el ticket (`pagadoHastaAlReanudar`; cobra de ahí hasta el periodo en curso).
 */
export interface ReanudaAlCobrar {
  desde: Mes;
  pagadoHasta: Mes | null;
  adeudoPrevio: AdeudoPrevio | null;
  pagadoHastaRecalculado: Mes;
  /** Spec 036 (M1): el mes en curso ya está pagado (`pagadoAlReanudar`): no se reactiva con un ticket sino sin cobrar (422 `REANUDAR_SIN_COBRAR`). */
  sinCobro: boolean;
}

export function reanudaAlCobrar(pagadoHasta: Mes | Fecha | null, suspendidoDesde: Mes | Fecha, periodoHoy: Mes | Fecha, tipoTitular: string): ReanudaAlCobrar {
  const r = pagadoAlReanudar(pagadoHasta, suspendidoDesde, periodoHoy, tipoTitular);
  return {
    desde: normalizarMes(suspendidoDesde),
    pagadoHasta: pagadoHasta === null ? null : normalizarMes(pagadoHasta),
    adeudoPrevio: adeudoAlSuspender(pagadoHasta, suspendidoDesde),
    pagadoHastaRecalculado: r.pagadoHasta,
    sinCobro: r.sinCobro,
  };
}
