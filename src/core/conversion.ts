import { compararMeses, diferenciaMeses, Fecha, Mes, normalizarMes, periodoDe, siguienteMes, sumarMeses } from './meses';

/**
 * Pagado hasta de un TAG que vuelve a cobrarse tras un tramo sin cobro (spec 005, R-5, D5-3, D5-8).
 * Se salta el tramo especial no pagado: desde el inicio del tramo (`max(mes(S0), P+1)`) hasta el mes anterior a hoy.
 * La deuda previa a la conversión conserva su número de meses y el mes de la reconversión se cobra.
 * Sin pagado hasta (nunca pagó) queda nulo: SIN_PAGO. Los periodos de S0 y de hoy se anclan al día de inicio (spec 007).
 */
export function pagadoHastaAlReconvertir(pagadoHasta: Mes | Fecha | null, sinCobroDesde: Fecha | null, hoy: Fecha, diaInicio: number): Mes | null {
  if (pagadoHasta === null) return null;
  const p = normalizarMes(pagadoHasta);
  const siguiente = siguienteMes(p);
  const inicio = sinCobroDesde === null ? siguiente : mayor(periodoDe(sinCobroDesde, diaInicio), siguiente);
  const k = Math.max(0, diferenciaMeses(inicio, periodoDe(hoy, diaInicio)));
  return sumarMeses(p, k);
}

export interface AdeudoPrevio {
  desde: Mes;
  hasta: Mes;
  meses: number;
}

/**
 * Meses que debía un TAG cuando dejó de cobrarse (spec 005, R-7, D5-2): de P+1 al mes anterior a la conversión.
 * Solo se ve; nulo si no hay pagado hasta, si nunca dejó de cobrarse o si no debía nada. El periodo de la conversión
 * se ancla al día de inicio (spec 007).
 */
export function adeudoPrevio(pagadoHasta: Mes | Fecha | null, sinCobroDesde: Fecha | null, diaInicio: number): AdeudoPrevio | null {
  if (pagadoHasta === null || sinCobroDesde === null) return null;
  const desde = siguienteMes(normalizarMes(pagadoHasta));
  const hasta = sumarMeses(periodoDe(sinCobroDesde, diaInicio), -1);
  const meses = diferenciaMeses(desde, hasta) + 1;
  return meses > 0 ? { desde, hasta, meses } : null;
}

const mayor = (a: Mes, b: Mes): Mes => (compararMeses(a, b) >= 0 ? a : b);

/**
 * Pagado hasta al reanudar un TAG o una casa suspendidos (spec 019; decisión del Chief del 2026-12-18, P2). `desde` es S0 (el
 * periodo en que se suspendió, una etiqueta "AAAA-MM") y `periodoHoy` es H (el periodo en curso al reanudar). Vuelve a cobrar
 * desde H y los meses S0..H−1 no se deben:
 * - P < S0: la deuda previa P+1..S0−1 se conserva (mismo número de meses) y se recorre para que termine en H−1: P' = P + (H − S0).
 * - P ≥ S0 (pagó meses de la suspensión o adelantados): el prepago no se recorre, P' = H − 1 (un reembolso se trata fuera).
 * - Sin pagado hasta (nunca pagó): P' = H − 1, debe solo H.
 * No es `pagadoHastaAlReconvertir` (spec 005): aquella recorre también lo prepagado.
 */
export function pagadoHastaAlReanudar(pagadoHasta: Mes | Fecha | null, desde: Mes | Fecha, periodoHoy: Mes | Fecha): Mes {
  const s0 = normalizarMes(desde);
  const h = normalizarMes(periodoHoy);
  const anteriorAHoy = sumarMeses(h, -1);
  if (pagadoHasta === null) return anteriorAHoy;
  const p = normalizarMes(pagadoHasta);
  if (compararMeses(p, s0) >= 0) return anteriorAHoy;
  return sumarMeses(p, Math.max(0, diferenciaMeses(s0, h)));
}
