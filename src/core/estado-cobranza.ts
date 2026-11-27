import { diasEntre, diferenciaMeses, Fecha, Mes, normalizarMes, ultimoDiaDelMes } from './meses';
import type { EstadoAdmin, EstadoCobranza } from './tipos';

export interface EntradaEstado {
  /** Mes (o fecha) hasta el que está pagado el TAG; nulo si nunca pagó. */
  pagadoHasta: Mes | Fecha | null;
  sinCobro: boolean;
  hoy: Fecha;
  mesesGracia: number;
  diasAviso: number;
}

/**
 * Regla de plan.md §Estado de cobranza. La función SQL `estado_cobranza` debe dar lo mismo
 * (la prueba de equivalencia de T-4 lo obliga).
 */
export function estadoCobranza(e: EntradaEstado): EstadoCobranza {
  if (e.sinCobro) return 'OK';
  if (e.pagadoHasta === null) return 'SIN_PAGO';
  const mesPagado = normalizarMes(e.pagadoHasta);
  const vence = ultimoDiaDelMes(mesPagado);
  if (e.hoy <= vence) {
    const mismoMes = normalizarMes(e.hoy) === mesPagado;
    return mismoMes || diasEntre(e.hoy, vence) <= e.diasAviso ? 'AVISAR' : 'OK';
  }
  const atraso = diferenciaMeses(mesPagado, normalizarMes(e.hoy));
  return atraso <= e.mesesGracia ? 'MOROSO' : 'SUSPENDER';
}

/** Entran en la carga al panel los TAGs OK, AVISAR o MOROSO con estado administrativo activo. */
export function entraEnCarga(estado: EstadoCobranza, estadoAdmin: EstadoAdmin): boolean {
  return estadoAdmin === 'activo' && (estado === 'OK' || estado === 'AVISAR' || estado === 'MOROSO');
}
