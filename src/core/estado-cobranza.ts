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

/**
 * Días que se corre "hoy" hacia atrás para decidir el paso a SUSPENDER con N días para pagar (spec 017, D-1): quien no
 * está al corriente al terminar el día D + N sale de la carga. Solo mueve el corte; AVISAR y `venceEl` siguen con
 * `desfaseVencimiento(D)` y la ventana D + 1 .. D + N es MOROSO (debe, pero sigue en la carga). Con N = 0 es `desfaseVencimiento`.
 * ÚNICO punto del corte en TypeScript; la sobrecarga SQL `estado_cobranza` de 7 argumentos lo replica (migración
 * 1797275700000) y la prueba de equivalencia falla si divergen.
 */
export function desfaseCorte(diaInicio: number, diasParaPagar: number): number {
  return desfaseVencimiento(diaInicio) + diasParaPagar;
}

/** Spec 017 (D-2): el corte D + N cae a más tardar el día 28 del mes en que inicia el periodo; con D = 1 el máximo de N es 27. */
export const DIA_MAXIMO_CORTE = 28;

/** Texto del 400 cuando D + N pasa del día 28 (validación del PATCH y traducción del CHECK en `FiltroErrores`). */
export const MENSAJE_DIAS_PARA_PAGAR = 'Los días para pagar más el día de inicio del periodo no pueden pasar del día 28.';

/**
 * Spec 017 (D-2): N ≥ 0 y D + N ≤ 28. Es la misma regla que el CHECK `privadas_dias_para_pagar_ck` (migración
 * 1797275700000), que queda de respaldo; el rango de D (1 a 28) lo valida el DTO aparte.
 */
export function diasParaPagarValidos(diaInicio: number, diasParaPagar: number): boolean {
  return diasParaPagar >= 0 && diaInicio + diasParaPagar <= DIA_MAXIMO_CORTE;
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
  /** `privadas.dias_para_pagar` (N ≥ 0, D + N ≤ 28; spec 017): días desde el inicio del periodo antes del corte. */
  diasParaPagar: number;
}

/** Periodos de atraso evaluados en el corte (hoy − (D + N)): lo que decide MOROSO contra SUSPENDER (spec 017, D-1). */
export function atrasoAlCorte(e: Pick<EntradaEstado, 'hoy' | 'diaInicio' | 'diasParaPagar'> & { pagadoHasta: Mes | Fecha }): number {
  return diferenciaMeses(normalizarMes(e.pagadoHasta), normalizarMes(sumarDias(e.hoy, -desfaseCorte(e.diaInicio, e.diasParaPagar))));
}

/**
 * Regla de plan.md §Estado de cobranza. La función SQL `estado_cobranza` debe dar lo mismo (la prueba de equivalencia
 * de T-4 lo obliga). Con día de inicio D (spec 007) se evalúa la regla calendario con hoy − desfaseVencimiento(D) días,
 * igual que la sobrecarga SQL de 6 argumentos (= la de 5 argumentos evaluada en hoy − D). Con N días para pagar (spec 017,
 * D-1) el paso a SUSPENDER se decide con `atrasoAlCorte` (hoy − (D + N)), como la sobrecarga SQL de 7 argumentos.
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
  return atrasoAlCorte({ ...e, pagadoHasta: mesPagado }) <= e.mesesGracia ? 'MOROSO' : 'SUSPENDER';
}

/** Entran en la carga al panel los TAGs OK, AVISAR o MOROSO con estado administrativo activo. */
export function entraEnCarga(estado: EstadoCobranza, estadoAdmin: EstadoAdmin): boolean {
  return estadoAdmin === 'activo' && (estado === 'OK' || estado === 'AVISAR' || estado === 'MOROSO');
}
