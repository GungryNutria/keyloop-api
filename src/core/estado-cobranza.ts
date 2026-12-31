import { type Calendario, diasAlCorte } from './calendario';
import { diasEntre, diferenciaMeses, Fecha, Mes, normalizarMes, sumarDias, ultimoDiaDelMes } from './meses';
import type { EstadoAdmin, EstadoCobranza, Suspension } from './tipos';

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
  /** El calendario de cobro activo de la privada, que recorre el corte (SCRUM-92); nulo: corte fijo. Obligatorio para que nadie lo olvide. */
  calendario: Calendario | null;
}

/** Periodos de atraso evaluados en el corte (hoy − (D + N), con N recorrido por el calendario): lo que decide MOROSO contra SUSPENDER (spec 017, D-1). */
export function atrasoAlCorte(e: Pick<EntradaEstado, 'hoy' | 'diaInicio' | 'diasParaPagar' | 'calendario'> & { pagadoHasta: Mes | Fecha }): number {
  const dias = diasAlCorte(e.hoy, e.diaInicio, e.diasParaPagar, e.calendario);
  return diferenciaMeses(normalizarMes(e.pagadoHasta), normalizarMes(sumarDias(e.hoy, -desfaseCorte(e.diaInicio, dias))));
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

/**
 * Etiqueta de un TAG o casa en SUSPENDER (spec 017, D-3; decisión del Chief del 2026-12-17, P1 → A): MOROSO desde el
 * segundo corte sin pagar (`atrasoAlCorte − mesesGracia ≥ 2`), SUSPENDIDO en el primero; nulo en cualquier otro estado
 * (incluido SIN_PAGO). Los dos salen de la carga igual: solo cambia la etiqueta, no `estadoCobranza` ni la carga.
 * Con D = 15, N = 10 y gracia 0, pagado hasta 2026-11 (vence el 15-dic): SUSPENDIDO del 26-dic al 25-ene, MOROSO desde el 26-ene.
 */
export function suspension(e: EntradaEstado): Suspension | null {
  if (estadoCobranza(e) !== 'SUSPENDER') return null;
  return atrasoAlCorte({ ...e, pagadoHasta: e.pagadoHasta as Mes | Fecha }) - e.mesesGracia >= 2 ? 'MOROSO' : 'SUSPENDIDO';
}

/**
 * Estatus del Excel de importación (REQ-101) que equivale a lo que calcula Keyloop (spec 017). El MOROSO del Excel es la
 * etiqueta "Moroso" de la operación, que desde la decisión del Chief del 2026-12-18 es cualquier corte sin pagar; Keyloop
 * usa MOROSO del enum para la ventana D + 1 .. D + N ("Por pagar"): MOROSO del Excel coincide con ese MOROSO o con
 * cualquier SUSPENDER (Suspendido o Moroso por `suspension`). SUSPENDER del Excel sigue coincidiendo con todo SUSPENDER
 * (así no aparecen diferencias nuevas con los archivos de antes). OK y AVISAR, igual que antes. La etiqueta ya no decide
 * (se conserva el parámetro para no cambiar a los llamadores).
 */
export function coincideEstatusExcel(estatus: string, estado: EstadoCobranza, _etiqueta: Suspension | null): boolean {
  if (estatus === 'MOROSO') return estado === 'MOROSO' || estado === 'SUSPENDER';
  return estatus === estado;
}

/**
 * Columna de `diferenciasEstatus.totales.keyloop` en la que cuenta un TAG: la del ESTATUS del Excel si coincide con él
 * (`coincideEstatusExcel`) y, si no, su `estadoCobranza`. Así los totales cuadran con `porTag`: un TAG en SUSPENDER
 * (cualquier corte) que el Excel marca MOROSO cuenta en MOROSO y no aparece como diferencia en los totales.
 */
export function estadoParaTotales(estatus: string | null, estado: EstadoCobranza, etiqueta: Suspension | null): string {
  return estatus !== null && coincideEstatusExcel(estatus, estado, etiqueta) ? estatus : estado;
}

/** Entran en la carga al panel los TAGs OK, AVISAR o MOROSO con estado administrativo activo y sin suspensión vigente (spec 019). */
export function entraEnCarga(estado: EstadoCobranza, estadoAdmin: EstadoAdmin, suspendido = false): boolean {
  return estadoAdmin === 'activo' && !suspendido && (estado === 'OK' || estado === 'AVISAR' || estado === 'MOROSO');
}
