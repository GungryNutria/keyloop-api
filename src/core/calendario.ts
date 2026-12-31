import { diasEntre, Fecha, Mes, normalizarMes, sumarDias, sumarMeses } from './meses';

/*
 * Calendario de cobro (SCRUM-92): el corte (primer día sin servicio) no cae en viernes, sábado, domingo ni en un día inhábil de la
 * privada; se recorre al siguiente lunes a jueves hábil. ÚNICO punto de la regla: el SQL no la conoce, recibe `diasAlCorte` como sus días para pagar.
 * Solo se mueve el corte: el vencimiento, los periodos y lo que cobra un ticket no dependen de esto.
 */

export interface Calendario {
  /** Primer periodo al que se le aplica; los anteriores siguen con el corte fijo. */
  aplicaDesde: Mes;
  /** Días en que la oficina cierra, sin los domingos (siempre cerrados). */
  inhabiles: ReadonlySet<Fecha>;
}

/** Lo más que se puede recorrer un corte al guardar. La cuenta de `diasAlCorte` aguanta hasta 27. */
export const MAXIMO_RECORRIDO = 14;

/** Día de la semana: 0 domingo a 6 sábado. */
export function diaDeLaSemana(f: Fecha): number {
  return new Date(`${f}T00:00:00Z`).getUTCDay();
}

export const esDomingo = (f: Fecha): boolean => diaDeLaSemana(f) === 0;

/** El corte fijo de un periodo, sin recorrer (spec 017): el día 1 de su mes + D + N. */
export function corteBase(periodo: Mes | Fecha, diaInicio: number, diasParaPagar: number): Fecha {
  return sumarDias(`${normalizarMes(periodo)}-01`, diaInicio + diasParaPagar);
}

/** Primer día sin servicio del periodo: desde `corteBase`, el primero de lunes a jueves que no sea inhábil. Sin calendario, `corteBase`. */
export function corteDe(periodo: Mes | Fecha, diaInicio: number, diasParaPagar: number, cal: Calendario | null): Fecha {
  let dia = corteBase(periodo, diaInicio, diasParaPagar);
  if (cal === null || normalizarMes(periodo) < cal.aplicaDesde) return dia;
  for (;;) {
    const semana = diaDeLaSemana(dia);
    if (semana >= 1 && semana <= 4 && !cal.inhabiles.has(dia)) return dia;
    dia = sumarDias(dia, 1);
  }
}

/**
 * Los días para pagar con los que se decide el estado de HOY: N más lo que se recorrió el corte del último periodo cuyo corte fijo ya llegó.
 * Con ellos, `atrasoAlCorte` y `estado_cobranza` cambian a SUSPENDER justo en `corteDe`. No sirve para la fecha de otro periodo.
 */
export function diasAlCorte(hoy: Fecha, diaInicio: number, diasParaPagar: number, cal: Calendario | null): number {
  if (cal === null) return diasParaPagar;
  const periodo = normalizarMes(sumarDias(hoy, -(diaInicio + diasParaPagar)));
  return diasParaPagar + diasEntre(corteBase(periodo, diaInicio, diasParaPagar), corteDe(periodo, diaInicio, diasParaPagar, cal));
}

/** Último día con la oficina abierta antes del corte (el sábado abre; el domingo y los inhábiles, no). Sin calendario, el anterior al corte. */
export function ultimoDiaDePago(corte: Fecha, cal: Calendario | null): Fecha {
  let dia = sumarDias(corte, -1);
  while (cal !== null && (esDomingo(dia) || cal.inhabiles.has(dia))) dia = sumarDias(dia, -1);
  return dia;
}

/** Al activar: el primer periodo cuyo corte fijo es posterior a hoy. Así, activar no cambia el estado de hoy de nadie. */
export function primerPeriodoQueAplica(hoy: Fecha, diaInicio: number, diasParaPagar: number): Mes {
  return sumarMeses(normalizarMes(sumarDias(hoy, -(diaInicio + diasParaPagar))), 1);
}

/** Los periodos de `desde` a `hasta`, los dos inclusive. */
export function periodosEntre(desde: Mes, hasta: Mes): Mes[] {
  const lista: Mes[] = [];
  for (let p = desde; p <= hasta; p = sumarMeses(p, 1)) lista.push(p);
  return lista;
}

/** Hasta qué fecha se pueden marcar días, en meses desde hoy. */
export const MESES_EDITABLES = 24;

/**
 * El primer corte que se recorrería más de `MAXIMO_RECORRIDO` días, o nulo. Revisa del último periodo cuyo corte fijo ya llegó al último que alcanzan
 * los días editables, y como si el calendario ya aplicara: lo capturado antes de activar debe servir al activar.
 */
export function corteMuyTarde(hoy: Fecha, diaInicio: number, diasParaPagar: number, inhabiles: ReadonlySet<Fecha>, aplicaDesde: Mes | null): { periodo: Mes; corteBase: Fecha; corte: Fecha } | null {
  const cal = { aplicaDesde: aplicaDesde ?? primerPeriodoQueAplica(hoy, diaInicio, diasParaPagar), inhabiles };
  for (const periodo of periodosEditables(hoy, diaInicio, diasParaPagar)) {
    const base = corteBase(periodo, diaInicio, diasParaPagar);
    const corte = corteDe(periodo, diaInicio, diasParaPagar, cal);
    if (diasEntre(base, corte) > MAXIMO_RECORRIDO) return { periodo, corteBase: base, corte };
  }
  return null;
}

/** Los periodos cuyo corte puede cambiar al editar días posteriores a hoy: desde el último cuyo corte fijo ya llegó (aún puede ir recorriéndose). */
export function periodosEditables(hoy: Fecha, diaInicio: number, diasParaPagar: number): Mes[] {
  return periodosEntre(normalizarMes(sumarDias(hoy, -(diaInicio + diasParaPagar))), sumarMeses(normalizarMes(hoy), MESES_EDITABLES));
}

export interface CambioDeCorte {
  periodo: Mes;
  antes: Fecha;
  despues: Fecha;
}

/** Los cortes que cambian al pasar de un calendario a otro, por periodo. */
export function cortesQueCambian(hoy: Fecha, diaInicio: number, diasParaPagar: number, antes: Calendario | null, despues: Calendario | null): CambioDeCorte[] {
  return periodosEditables(hoy, diaInicio, diasParaPagar)
    .map((periodo) => ({ periodo, antes: corteDe(periodo, diaInicio, diasParaPagar, antes), despues: corteDe(periodo, diaInicio, diasParaPagar, despues) }))
    .filter((c) => c.antes !== c.despues);
}
