import { estadoCobranza } from '../../core/estado-cobranza';
import { suspendeEl } from '../../core/fechas-cobranza';
import { inicioPeriodo, normalizarMes, sumarMeses } from '../../core/meses';
import { estadoConReanudacion, reanudadoVigente } from '../../core/suspendido';

export interface ReglasPago {
  hoy: string;
  mesesGracia: number;
  diasAviso: number;
  diaInicio: number;
  diasParaPagar: number;
}

/**
 * Hasta cuándo puede pagar un TAG o una casa en MOROSO (la ventana de pago, spec 017): el día del corte, primer día en SUSPENDER. Es el
 * `suspendeEl` de la vista del residente, con la gracia; sin gracia y debiendo solo el periodo en curso es `corteDelPeriodo(hoy, D, N)`.
 * Un reanudado (spec 019) en su periodo paga a más tardar al iniciar el periodo siguiente. Nulo si no está en MOROSO.
 */
export function limitePago(x: { pagadoHasta: string | null; sinCobro: boolean; reanudado: string | null }, r: ReglasPago): string | null {
  if (x.sinCobro || x.pagadoHasta === null) return null;
  const sinCapa = estadoCobranza({ pagadoHasta: x.pagadoHasta, sinCobro: false, ...r });
  const reanudado = reanudadoVigente(x.reanudado, x.pagadoHasta, r.hoy, r.diaInicio);
  if (estadoConReanudacion(sinCapa, reanudado) !== 'MOROSO') return null;
  if (reanudado && sinCapa === 'SUSPENDER') return inicioPeriodo(sumarMeses(normalizarMes(x.reanudado as string), 1), r.diaInicio);
  return suspendeEl(x.pagadoHasta, r.mesesGracia, r.diaInicio, r.diasParaPagar);
}
