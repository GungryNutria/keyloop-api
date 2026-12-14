import { desfaseVencimiento } from './estado-cobranza';
import { Fecha, Mes, normalizarMes, sumarDias, sumarMeses, ultimoDiaDelMes } from './meses';

/**
 * Último día en que el TAG sigue al corriente: el día D del mes siguiente al pagado, inclusive (REQ-R25; spec 007, D-8).
 */
export function venceEl(pagadoHasta: Mes | Fecha, diaInicio: number): Fecha {
  return sumarDias(ultimoDiaDelMes(normalizarMes(pagadoHasta)), desfaseVencimiento(diaInicio));
}

/**
 * Día 1 del mes `pagadoHasta + gracia + 1`, corrido `desfaseVencimiento(D)` días: desde ese día el TAG pasa de MOROSO a
 * SUSPENDER (REQ-R25). Es la misma regla de `estadoCobranza`: SUSPENDER cuando el atraso supera la gracia.
 */
export function suspendeEl(pagadoHasta: Mes | Fecha, mesesGracia: number, diaInicio: number): Fecha {
  return sumarDias(`${sumarMeses(normalizarMes(pagadoHasta), mesesGracia + 1)}-01`, desfaseVencimiento(diaInicio));
}
