import type { AdeudoPrevio } from './conversion';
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

/** Lo que debía al suspenderse (de P+1 a S0−1): se conserva al reanudar. Nulo si nunca pagó o si no debía nada. */
export function adeudoAlSuspender(pagadoHasta: Mes | Fecha | null, desde: Mes | Fecha): AdeudoPrevio | null {
  if (pagadoHasta === null) return null;
  const inicio = siguienteMes(normalizarMes(pagadoHasta));
  const fin = sumarMeses(normalizarMes(desde), -1);
  const meses = diferenciaMeses(inicio, fin) + 1;
  return meses > 0 ? { desde: inicio, hasta: fin, meses } : null;
}

export interface VistaSuspendido {
  /** S0, "AAAA-MM". */
  desde: Mes;
  vigente: boolean;
  adeudoPrevio: AdeudoPrevio | null;
}

/** El bloque `suspendido` de las vistas de TAG y casa; nulo si no está suspendido. */
export function vistaSuspendido(desde: Mes | Fecha | null, pagadoHasta: Mes | Fecha | null, hoy: Fecha, diaInicio: number): VistaSuspendido | null {
  if (desde === null) return null;
  return { desde: normalizarMes(desde), vigente: suspendidoVigente(desde, hoy, diaInicio), adeudoPrevio: adeudoAlSuspender(pagadoHasta, desde) };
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
}

export interface RechazoSuspension {
  estado: 400 | 422;
  codigo: 'VALIDACION' | 'MOTIVO_REQUERIDO' | 'TRANSICION_INVALIDA' | 'TIENE_ADEUDO';
  mensaje: string;
}

/**
 * Debe meses anteriores al periodo en curso H (regla del Chief del 2026-12-18, "no puedes suspender si debe"): P < H − 1. Deber
 * solo H sí permite suspender. Sin pagado hasta también cuenta como adeudo: es SIN_PAGO en `estadoCobranza` (fuera de la carga),
 * y en Keyloop un TAG con cobro siempre nace pagado por su ticket de alta, así que P nulo es un importado o una casa que nunca
 * pagó; ante la duda se rechaza.
 */
export function tieneAdeudo(pagadoHasta: Mes | Fecha | null, periodoHoy: Mes): boolean {
  return pagadoHasta === null || compararMeses(normalizarMes(pagadoHasta), sumarMeses(periodoHoy, -1)) < 0;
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
  if (s.accion === 'suspender' && tieneAdeudo(s.pagadoHasta, s.periodoHoy)) {
    return { estado: 422, codigo: 'TIENE_ADEUDO', mensaje: 'Tiene meses vencidos sin pagar: se suspende cuando esté al corriente.' };
  }
  return null;
}
