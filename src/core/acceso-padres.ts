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

export type MotivoEntrada = 'nuevo' | 'pagó' | 'acceso de padres reabierto';

/**
 * Por qué entra un TAG que no estaba en la carga anterior. `anterior`: nulo si no hay; `padresSuspendidos` es el switch con el que
 * se generó, así que un padre que vuelve estaba fuera por el switch (haya pagado o no mientras tanto).
 */
export function motivoEntrada(tagCreadoEn: Date, titular: TitularPuesto, anterior: { generadaEn: Date; padresSuspendidos: boolean } | null): MotivoEntrada {
  if (!anterior || tagCreadoEn > anterior.generadaEn) return 'nuevo';
  return fueraPorAccesoPadres(anterior.padresSuspendidos, titular) ? 'acceso de padres reabierto' : 'pagó';
}
