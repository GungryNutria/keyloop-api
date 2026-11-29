import { Fecha, Mes, normalizarMes, sumarMeses, ultimoDiaDelMes } from './meses';

/** Último día del mes de `pagadoHasta`: hasta ahí abre sin problema (REQ-R25). */
export function venceEl(pagadoHasta: Mes | Fecha): Fecha {
  return ultimoDiaDelMes(normalizarMes(pagadoHasta));
}

/**
 * Día 1 del mes `pagadoHasta + gracia + 1`: desde ese día el TAG pasa de MOROSO a SUSPENDER (REQ-R25).
 * Es la misma regla de `estadoCobranza`: SUSPENDER cuando el atraso en meses supera la gracia.
 */
export function suspendeEl(pagadoHasta: Mes | Fecha, mesesGracia: number): Fecha {
  return `${sumarMeses(normalizarMes(pagadoHasta), mesesGracia + 1)}-01`;
}
