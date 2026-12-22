/*
 * Switch «Acceso de padres de familia» (spec 028). Con el switch encendido, los TAGs de los padres salen de la carga al panel. Es una
 * capa encima de la cobranza: no toca `estado_cobranza`, `pagado_hasta` ni la suspensión 019 (`suspendido_desde`, que bloquea el cobro).
 */

/** Lo que decide si un titular es padre de familia: su tipo y, en un escolar, su puesto. */
export interface TitularPuesto {
  tipo: string;
  puesto: string | null;
}

/**
 * Padre de familia: todo escolar que no sea `docente`. Un puesto sin capturar cuenta como padre (S2). El tipo manda: al convertir
 * a un titular su puesto se conserva (spec 005, D5-7), pero ya no es escolar.
 */
export function esPadreDeFamilia(t: TitularPuesto): boolean {
  return t.tipo === 'escolar' && t.puesto !== 'docente';
}

/** Fuera de la carga por el switch de la privada (`privadas.padres_suspendidos`). */
export function fueraPorAccesoPadres(padresSuspendidos: boolean, t: TitularPuesto): boolean {
  return padresSuspendidos && esPadreDeFamilia(t);
}

export type MotivoEntrada = 'nuevo' | 'pagó' | 'acceso de padres reabierto' | 'marcado como personal escolar';

export interface CargaAnterior {
  generadaEn: Date;
  /** El switch con el que se generó. */
  padresSuspendidos: boolean;
}

/**
 * Por qué entra un TAG que no estaba en la carga anterior (nula si no hay). `puestoAnterior` es el puesto que tenía el titular al
 * generarse esa carga: si entonces quedó fuera por el switch, vuelve porque se reabrió o porque lo marcaron como docente, no porque pagó.
 */
export function motivoEntrada(tagCreadoEn: Date, titular: TitularPuesto, anterior: CargaAnterior | null, puestoAnterior: string | null = titular.puesto): MotivoEntrada {
  if (!anterior || tagCreadoEn > anterior.generadaEn) return 'nuevo';
  if (!fueraPorAccesoPadres(anterior.padresSuspendidos, { tipo: titular.tipo, puesto: puestoAnterior })) return 'pagó';
  return esPadreDeFamilia(titular) ? 'acceso de padres reabierto' : 'marcado como personal escolar';
}
