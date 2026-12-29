import type { Centavos } from './dinero';
import { ErrorNegocio } from './errores';

/**
 * Anulación con devolución (spec 043). El cobro se queda en su día y la devolución sale el día en que se entrega. Lo no devuelto solo se usa
 * en el ticket que sustituye al anulado; si nadie lo usa, se queda en la caja.
 */

/** Horas para pedir la anulación, desde que se emitió el ticket. */
export const PLAZO_ANULACION_HORAS = 48;
/** Spec 052: horas para cobrar el ticket que sustituye a un anulado, desde que se autorizó la anulación (antes 48). */
export const PLAZO_SUSTITUCION_HORAS = 24;

export const METODOS_DEVOLUCION = ['efectivo', 'transferencia'] as const;
export type MetodoDevolucion = (typeof METODOS_DEVOLUCION)[number];

export interface Devolucion {
  montoCentavos: Centavos;
  /** Nulo si no se devuelve nada. */
  metodo: MetodoDevolucion | null;
}

/** La devolución al anular: hay que decidirla siempre (0 = no se devuelve) y va de 0 al total del ticket. */
export function decidirDevolucion(totalCentavos: Centavos, d: { montoCentavos: Centavos; metodo?: MetodoDevolucion | null } | undefined): Devolucion {
  if (!d) throw new ErrorNegocio('DEVOLUCION_REQUERIDA', 'Elige si se devuelve dinero.', { maximoCentavos: totalCentavos });
  if (!Number.isSafeInteger(d.montoCentavos) || d.montoCentavos < 0) throw new ErrorNegocio('MONTO_INVALIDO', 'Los montos van en centavos enteros, sin negativos.', { campo: 'devolucion.montoCentavos' });
  if (d.montoCentavos > totalCentavos) throw new ErrorNegocio('DEVOLUCION_EXCEDE', 'No se puede devolver más de lo cobrado.', { maximoCentavos: totalCentavos });
  if (d.montoCentavos === 0) return { montoCentavos: 0, metodo: null };
  return { montoCentavos: d.montoCentavos, metodo: exigirMetodo(d.metodo) };
}

/** El método de una devolución con dinero. */
export function exigirMetodo(metodo: MetodoDevolucion | null | undefined): MetodoDevolucion {
  if (!metodo || !METODOS_DEVOLUCION.includes(metodo)) throw new ErrorNegocio('METODO_REQUERIDO', 'Elige cómo se devuelve: efectivo o transferencia.');
  return metodo;
}

/** El ticket nuevo usa `min(saldo, total)`; cobra lo que falte o devuelve lo que sobre. */
export function aplicarSaldo(totalCentavos: Centavos, saldoCentavos: Centavos): { aplicadoCentavos: Centavos; porCobrarCentavos: Centavos; porDevolverCentavos: Centavos } {
  for (const x of [totalCentavos, saldoCentavos]) if (!Number.isSafeInteger(x) || x < 0) throw new RangeError(`centavos inválidos: ${x}`);
  const aplicadoCentavos = Math.min(saldoCentavos, totalCentavos);
  return { aplicadoCentavos, porCobrarCentavos: totalCentavos - aplicadoCentavos, porDevolverCentavos: saldoCentavos - aplicadoCentavos };
}
