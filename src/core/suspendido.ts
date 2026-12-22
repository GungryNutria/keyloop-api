import type { AdeudoPrevio } from './conversion';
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

/** Spec 027: el motivo de la bitácora de una suspensión automática (sin columna propia: ver `suspensionAutomatica`). */
export const MOTIVO_SUSPENSION_AUTOMATICA = 'Suspensión automática: sin pagos registrados';

/**
 * Spec 027 (R1): la suspensión es automática si el TAG o la casa está suspendido y nunca ha registrado un pago (`pagado_hasta` nulo).
 * No hay columna nueva: una suspensión que pide un supervisor (019) nunca deja `pagado_hasta` nulo, porque `tieneAdeudo` la rechaza.
 * Se quita cobrando el mes en curso en la caja (P1), no con «Reanudar», que dejaría entrar gratis el periodo.
 */
export function suspensionAutomatica(desde: Mes | Fecha | null, pagadoHasta: Mes | Fecha | null): boolean {
  return desde !== null && pagadoHasta === null;
}

/**
 * Spec 027 (R2): un TAG nace suspendido (o, si lo cubre su casa, la casa) si se cobra por su cuenta y no tiene ningún pago: activo, con
 * cobro, sin `pagado_hasta` y sin suspensión. Los de visita y personal especial importados (P5) los excluye quien llama.
 */
export function naceSuspendido(t: { estadoAdmin: string; sinCobro: boolean; pagadoHasta: Mes | Fecha | null; suspendidoDesde: Mes | Fecha | null }): boolean {
  return t.estadoAdmin === 'activo' && !t.sinCobro && t.pagadoHasta === null && t.suspendidoDesde === null;
}

export interface VistaSuspendido {
  /** S0, "AAAA-MM". */
  desde: Mes;
  vigente: boolean;
  adeudoPrevio: AdeudoPrevio | null;
  /** Spec 027: suspensión automática (sin pagos registrados): se reactiva cobrando el mes en curso, no con «Reanudar». */
  automatica: boolean;
}

/** El bloque `suspendido` de las vistas de TAG y casa; nulo si no está suspendido. */
export function vistaSuspendido(desde: Mes | Fecha | null, pagadoHasta: Mes | Fecha | null, hoy: Fecha, diaInicio: number): VistaSuspendido | null {
  if (desde === null) return null;
  return {
    desde: normalizarMes(desde), vigente: suspendidoVigente(desde, hoy, diaInicio), adeudoPrevio: adeudoAlSuspender(pagadoHasta, desde),
    automatica: suspensionAutomatica(desde, pagadoHasta),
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
  codigo: 'VALIDACION' | 'MOTIVO_REQUERIDO' | 'TRANSICION_INVALIDA' | 'TIENE_ADEUDO' | 'REACTIVAR_COBRANDO';
  mensaje: string;
}

/**
 * Tiene adeudo para suspender (reglas del Chief del 2026-12-18, "no puedes suspender si debe"): debe meses anteriores al periodo
 * en curso H (P < H − 1), o ya pasó el corte de H sin pagarlo (`estadoCobranza` SUSPENDER). Deber solo H dentro de la ventana
 * D + 1 .. D + N sí permite suspender. Sin pagado hasta también cuenta (SIN_PAGO, fuera de la carga): un TAG o una casa que nunca
 * registró un pago (importado sin fecha, plástico vendido sin mes, personal especial dado de alta sin cobro, casa sin cuota) ya
 * queda suspendido solo desde la spec 027 (`suspensionAutomatica`), así que no se le pide otra suspensión.
 */
export function tieneAdeudo(pagadoHasta: Mes | Fecha | null, periodoHoy: Mes, estado: EstadoCobranza): boolean {
  return pagadoHasta === null || estado === 'SUSPENDER' || compararMeses(normalizarMes(pagadoHasta), sumarMeses(periodoHoy, -1)) < 0;
}

/**
 * Reglas comunes de suspender y reanudar, en este orden: motivo, `desde` (decisión del Chief, P2: se suspende en el momento, así
 * que solo se admite el periodo en curso; cualquier otro valor es 400), la transición (no se suspende dos veces ni se reanuda lo
 * que no está suspendido; spec 027: una suspensión automática no se reanuda, 422 `REACTIVAR_COBRANDO`) y, al suspender, que no deba
 * meses anteriores a H (`tieneAdeudo`, 422 `TIENE_ADEUDO`). Nulo si procede.
 * Las reglas propias del TAG (estado administrativo, cubierto por la casa) van aparte.
 */
export function rechazoSuspension(s: SolicitudSuspension): RechazoSuspension | null {
  if (typeof s.motivo !== 'string' || s.motivo.trim() === '') return { estado: 422, codigo: 'MOTIVO_REQUERIDO', mensaje: 'El cambio de estado necesita un motivo.' };
  if (s.accion === 'suspender' && s.desdePedido !== undefined && s.desdePedido !== s.periodoHoy) {
    return { estado: 400, codigo: 'VALIDACION', mensaje: `La suspensión empieza en el periodo en curso (${s.periodoHoy}).` };
  }
  if (s.accion === 'suspender' && s.desdeActual !== null) return { estado: 422, codigo: 'TRANSICION_INVALIDA', mensaje: 'Ya está suspendido.' };
  if (s.accion === 'reanudar' && s.desdeActual === null) return { estado: 422, codigo: 'TRANSICION_INVALIDA', mensaje: 'No está suspendido: no hay qué reanudar.' };
  // Spec 027 (P1): la suspensión automática no se reanuda gratis; se quita con el ticket que cobra el mes en curso (también el cajero).
  if (s.accion === 'reanudar' && suspensionAutomatica(s.desdeActual, s.pagadoHasta)) {
    return { estado: 422, codigo: 'REACTIVAR_COBRANDO', mensaje: 'Se suspendió solo porque no tiene pagos registrados: se reactiva cobrando el mes en curso en la caja.' };
  }
  if (s.accion === 'suspender' && tieneAdeudo(s.pagadoHasta, s.periodoHoy, s.estadoCobranza)) {
    return { estado: 422, codigo: 'TIENE_ADEUDO', mensaje: 'Tiene adeudo vencido: se suspende cuando esté al corriente.' };
  }
  return null;
}
