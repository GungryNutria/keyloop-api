import { diasEntre, diferenciaMeses, Fecha, Mes, normalizarMes, sumarDias, ultimoDiaDelMes } from './meses';
import type { EstadoAdmin, EstadoCobranza } from './tipos';

/**
 * Días que se corre "hoy" hacia atrás para evaluar la regla calendario de vencimiento con día de inicio D (spec 007).
 * Regla del Chief (spec 007, D-7/D-8): el periodo inicia el día D y acaba el día D del mes siguiente, inclusive; el D + 1
 * ya cuenta como atraso y de ahí corren los meses de gracia ⇒ desfase D, también con D = 1 (al corriente el día 1).
 * ÚNICO punto del desfase en TypeScript; la sobrecarga SQL `estado_cobranza` de 6 argumentos lo replica (migración
 * 1797275000000) y la prueba de equivalencia (AC-2) falla si divergen.
 */
export function desfaseVencimiento(diaInicio: number): number {
  return diaInicio;
}

export interface EntradaEstado {
  /** Periodo (o fecha de su día 1) hasta el que está pagado el TAG; nulo si nunca pagó. */
  pagadoHasta: Mes | Fecha | null;
  sinCobro: boolean;
  hoy: Fecha;
  mesesGracia: number;
  diasAviso: number;
  /** `privadas.dia_inicio_periodo` (1 a 28; spec 007). */
  diaInicio: number;
}

/**
 * Regla de plan.md §Estado de cobranza. La función SQL `estado_cobranza` debe dar lo mismo (la prueba de equivalencia
 * de T-4 lo obliga). Con día de inicio D (spec 007) se evalúa la regla calendario con hoy − desfaseVencimiento(D) días,
 * igual que la sobrecarga SQL de 6 argumentos (= la de 5 argumentos evaluada en hoy − D).
 */
export function estadoCobranza(e: EntradaEstado): EstadoCobranza {
  if (e.sinCobro) return 'OK';
  if (e.pagadoHasta === null) return 'SIN_PAGO';
  const hoy = sumarDias(e.hoy, -desfaseVencimiento(e.diaInicio));
  const mesPagado = normalizarMes(e.pagadoHasta);
  const vence = ultimoDiaDelMes(mesPagado);
  if (hoy <= vence) {
    const mismoMes = normalizarMes(hoy) === mesPagado;
    return mismoMes || diasEntre(hoy, vence) <= e.diasAviso ? 'AVISAR' : 'OK';
  }
  const atraso = diferenciaMeses(mesPagado, normalizarMes(hoy));
  return atraso <= e.mesesGracia ? 'MOROSO' : 'SUSPENDER';
}

/** Entran en la carga al panel los TAGs OK, AVISAR o MOROSO con estado administrativo activo. */
export function entraEnCarga(estado: EstadoCobranza, estadoAdmin: EstadoAdmin): boolean {
  return estadoAdmin === 'activo' && (estado === 'OK' || estado === 'AVISAR' || estado === 'MOROSO');
}
