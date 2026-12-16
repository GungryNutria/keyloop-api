import { desfaseCorte, desfaseVencimiento } from './estado-cobranza';
import { Fecha, Mes, normalizarMes, sumarDias, sumarMeses, ultimoDiaDelMes } from './meses';

/**
 * Último día en que el TAG sigue al corriente: el día D del mes siguiente al pagado, inclusive (REQ-R25; spec 007, D-8).
 */
export function venceEl(pagadoHasta: Mes | Fecha, diaInicio: number): Fecha {
  return sumarDias(ultimoDiaDelMes(normalizarMes(pagadoHasta)), desfaseVencimiento(diaInicio));
}

/**
 * Día 1 del mes `pagadoHasta + gracia + 1`, corrido `desfaseCorte(D, N)` días: desde ese día el TAG pasa de MOROSO a
 * SUSPENDER y sale de la carga (REQ-R25; spec 017, D-1). Es la misma regla de `estadoCobranza`: SUSPENDER cuando el
 * atraso al corte supera la gracia. Con N = 0 es la fecha de la spec 007.
 */
export function suspendeEl(pagadoHasta: Mes | Fecha, mesesGracia: number, diaInicio: number, diasParaPagar: number): Fecha {
  return sumarDias(`${sumarMeses(normalizarMes(pagadoHasta), mesesGracia + 1)}-01`, desfaseCorte(diaInicio, diasParaPagar));
}
