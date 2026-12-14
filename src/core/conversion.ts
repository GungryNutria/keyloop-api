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
