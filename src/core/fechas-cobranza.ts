import { type Calendario, corteDe } from './calendario';
import { desfaseVencimiento } from './estado-cobranza';
import { Fecha, Mes, normalizarMes, periodoDe, siguienteMes, sumarDias, sumarMeses, ultimoDiaDelMes } from './meses';

/**
 * Último día en que el TAG sigue al corriente: el día D del mes siguiente al pagado, inclusive (REQ-R25; spec 007, D-8).
 */
export function venceEl(pagadoHasta: Mes | Fecha, diaInicio: number): Fecha {
  return sumarDias(ultimoDiaDelMes(normalizarMes(pagadoHasta)), desfaseVencimiento(diaInicio));
}

/**
 * El periodo que vence (el del aviso 1 de la spec 021): el siguiente al que hay que tener pagado hoy para estar al corriente. Es la misma
 * cuenta de `estadoCobranza` (hoy − D): quien lo tiene pagado hasta el anterior está en AVISAR y su `venceEl` es hoy o después.
 */
export function periodoQueVence(hoy: Fecha, diaInicio: number): Mes {
  return siguienteMes(normalizarMes(sumarDias(hoy, -desfaseVencimiento(diaInicio))));
}

/**
 * Día 1 del mes `pagadoHasta + gracia + 1`, corrido D + N días y recorrido por el calendario (`corteDe`): desde ese día el TAG pasa de MOROSO a
 * SUSPENDER y sale de la carga (REQ-R25; spec 017, D-1). Es la misma regla de `estadoCobranza`: SUSPENDER cuando el
 * atraso al corte supera la gracia. Con N = 0 es la fecha de la spec 007.
 */
export function suspendeEl(pagadoHasta: Mes | Fecha, mesesGracia: number, diaInicio: number, diasParaPagar: number, calendario: Calendario | null): Fecha {
  return corteDe(sumarMeses(normalizarMes(pagadoHasta), mesesGracia + 1), diaInicio, diasParaPagar, calendario);
}

/**
 * Día del corte del periodo que corre en `hoy` (spec 017, D-10): el día 1 del mes en que inició + D + N, es decir el día
 * D + N + 1 de ese mes (con D + N = 28 en febrero no bisiesto, el 1 de marzo), recorrido por el calendario si está activo. Desde ese día quien no cubrió el periodo
 * anterior pasa a SUSPENDER: es `suspendeEl(periodo − 1, 0, D, N)`. No depende de la gracia. `hoy` ya viene en la zona de la privada.
 */
export function corteDelPeriodo(hoy: Fecha, diaInicio: number, diasParaPagar: number, calendario: Calendario | null): Fecha {
  return corteDe(periodoDe(hoy, diaInicio), diaInicio, diasParaPagar, calendario);
}
