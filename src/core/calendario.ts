import { diasEntre, Fecha, Mes, normalizarMes, sumarDias, sumarMeses } from './meses';

/*
 * Calendario de cobro (SCRUM-92): el corte (primer día sin servicio) no cae en viernes, sábado, domingo ni en un día marcado de la
 * privada; se recorre al siguiente lunes a jueves hábil. ÚNICO punto de la regla: el SQL no la conoce, recibe `diasAlCorte` como sus días para pagar.
 * Solo se mueve el corte: el vencimiento, los periodos y lo que cobra un ticket no dependen de esto.
 */

/** `inhabil`: la oficina no abre. `posponer`: abre y se puede pagar, pero ese día no se hace corte. El corte no cae en ninguno de los dos. */
export const TIPOS_DIA = ['inhabil', 'posponer'] as const;
export type TipoDia = (typeof TIPOS_DIA)[number];

export interface Calendario {
  /** Primer periodo al que se le aplica; los anteriores siguen con el corte fijo. */
  aplicaDesde: Mes;
  /** Los días marcados y su tipo, sin los domingos (siempre cerrados). */
  dias: ReadonlyMap<Fecha, TipoDia>;
}

/** Lo más que se puede recorrer un corte al guardar. La cuenta de `diasAlCorte` aguanta hasta 27. */
export const MAXIMO_RECORRIDO = 14;

/** Día de la semana: 0 domingo a 6 sábado. */
export function diaDeLaSemana(f: Fecha): number {
  return new Date(`${f}T00:00:00Z`).getUTCDay();
}

/** De viernes a domingo nunca hay corte, sin que nadie marque nada. */
export const sinCorteDeCajon = (f: Fecha): boolean => [0, 5, 6].includes(diaDeLaSemana(f));

export const esDomingo = (f: Fecha): boolean => diaDeLaSemana(f) === 0;

/** El corte fijo de un periodo, sin recorrer (spec 017): el día 1 de su mes + D + N. */
export function corteBase(periodo: Mes | Fecha, diaInicio: number, diasParaPagar: number): Fecha {
  return sumarDias(`${normalizarMes(periodo)}-01`, diaInicio + diasParaPagar);
}

/** Primer día sin servicio del periodo: desde `corteBase`, el primero de lunes a jueves sin marcar. Sin calendario, `corteBase`. */
export function corteDe(periodo: Mes | Fecha, diaInicio: number, diasParaPagar: number, cal: Calendario | null): Fecha {
  let dia = corteBase(periodo, diaInicio, diasParaPagar);
  if (cal === null || normalizarMes(periodo) < cal.aplicaDesde) return dia;
  for (;;) {
    if (!sinCorteDeCajon(dia) && !cal.dias.has(dia)) return dia;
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

/** Último día con la oficina abierta antes del corte (el sábado y los `posponer` abren; el domingo y los `inhabil`, no). Sin calendario, el anterior al corte. */
export function ultimoDiaDePago(corte: Fecha, cal: Calendario | null): Fecha {
  let dia = sumarDias(corte, -1);
  while (cal !== null && (esDomingo(dia) || cal.dias.get(dia) === 'inhabil')) dia = sumarDias(dia, -1);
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
export function corteMuyTarde(hoy: Fecha, diaInicio: number, diasParaPagar: number, dias: Calendario['dias'], aplicaDesde: Mes | null): { periodo: Mes; corteBase: Fecha; corte: Fecha } | null {
  const cal = { aplicaDesde: aplicaDesde ?? primerPeriodoQueAplica(hoy, diaInicio, diasParaPagar), dias };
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
  corteAntes: Fecha;
  corte: Fecha;
  ultimoDiaPagoAntes: Fecha;
  ultimoDiaPago: Fecha;
}

/** Los periodos con el corte por llegar a los que les cambia el corte o el último día para pagar (cerrar el sábado anterior mueve solo el segundo). */
export function cortesQueCambian(hoy: Fecha, diaInicio: number, diasParaPagar: number, antes: Calendario | null, despues: Calendario | null): CambioDeCorte[] {
  return periodosEditables(hoy, diaInicio, diasParaPagar)
    .map((periodo) => {
      const [corteAntes, corte] = [antes, despues].map((c) => corteDe(periodo, diaInicio, diasParaPagar, c));
      return { periodo, corteAntes, corte, ultimoDiaPagoAntes: ultimoDiaDePago(corteAntes, antes), ultimoDiaPago: ultimoDiaDePago(corte, despues) };
    })
    .filter((c) => c.corte > hoy && (c.corteAntes !== c.corte || c.ultimoDiaPagoAntes !== c.ultimoDiaPago));
}
