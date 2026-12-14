/** Mes calendario como "AAAA-MM". */
export type Mes = string;
/** Fecha como "AAAA-MM-DD". */
export type Fecha = string;

const RE_MES = /^(\d{4})-(0[1-9]|1[0-2])$/;
const RE_FECHA = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

export function esFecha(x: string): boolean {
  if (!RE_FECHA.test(x)) return false;
  return ultimoDiaDelMes(x.slice(0, 7)) >= x;
}

export function esMes(x: string): boolean {
  return RE_MES.test(x);
}

/** Acepta "AAAA-MM" o "AAAA-MM-DD" y devuelve el mes. */
export function normalizarMes(x: string): Mes {
  const m = RE_MES.test(x) ? x : RE_FECHA.test(x) ? x.slice(0, 7) : null;
  if (m === null) throw new RangeError(`mes o fecha inválidos: ${x}`);
  return m;
}

function indice(m: Mes): number {
  const [, a, mm] = RE_MES.exec(normalizarMes(m)) as RegExpExecArray;
  return Number(a) * 12 + Number(mm) - 1;
}

function desdeIndice(i: number): Mes {
  const anio = Math.floor(i / 12);
  return `${String(anio).padStart(4, '0')}-${String((i % 12) + 1).padStart(2, '0')}`;
}

export function sumarMeses(m: Mes, n: number): Mes {
  return desdeIndice(indice(m) + n);
}

export function siguienteMes(m: Mes): Mes {
  return sumarMeses(m, 1);
}

/** Meses de `a` a `b` (positivo si b es posterior). */
export function diferenciaMeses(a: Mes, b: Mes): number {
  return indice(b) - indice(a);
}

export function compararMeses(a: Mes, b: Mes): number {
  return indice(a) - indice(b);
}

/** `cantidad` meses consecutivos a partir de `desde`. */
export function rangoMeses(desde: Mes, cantidad: number): Mes[] {
  return Array.from({ length: cantidad }, (_, i) => sumarMeses(desde, i));
}

export function ultimoDiaDelMes(m: Mes): Fecha {
  const mes = normalizarMes(m);
  const [a, mm] = mes.split('-').map(Number);
  const dia = new Date(Date.UTC(a, mm, 0)).getUTCDate();
  return `${mes}-${String(dia).padStart(2, '0')}`;
}

function aMs(f: Fecha): number {
  const r = RE_FECHA.exec(f);
  if (!r) throw new RangeError(`fecha inválida: ${f}`);
  return Date.UTC(Number(r[1]), Number(r[2]) - 1, Number(r[3]));
}

/** Días de `a` a `b` (positivo si b es posterior). */
export function diasEntre(a: Fecha, b: Fecha): number {
  return Math.round((aMs(b) - aMs(a)) / 86_400_000);
}

/** Suma `n` días a una fecha. */
export function sumarDias(f: Fecha, n: number): Fecha {
  return new Date(aMs(f) + n * 86_400_000).toISOString().slice(0, 10);
}

/** Suma `n` meses a una fecha; si el día no existe en el mes de llegada, queda el último día de ese mes. */
export function sumarMesesFecha(f: Fecha, n: number): Fecha {
  const mes = sumarMeses(f.slice(0, 7), n);
  const dia = Math.min(Number(f.slice(8)), Number(ultimoDiaDelMes(mes).slice(8)));
  return `${mes}-${String(dia).padStart(2, '0')}`;
}

/*
 * Periodo de cobro anclado al día de inicio D de la privada (spec 007, R-3, D-8): inicia el día D de un mes, acaba el día D
 * del mes siguiente (inclusive: ese día lo pagado aún cubre) y lleva el nombre del mes en que empieza. D va de 1 a 28, así
 * que el día D existe en todo mes. El día D es a la vez el último cubierto del periodo anterior y el primero del siguiente.
 */

/** Periodo (etiqueta "AAAA-MM") que corre en una fecha: el último que ya inició. Con D = 1 es el mes calendario. */
export function periodoDe(f: Fecha, diaInicio: number): Mes {
  return normalizarMes(sumarDias(f, 1 - diaInicio));
}

/** Primer día real del periodo `m`. */
export function inicioPeriodo(m: Mes, diaInicio: number): Fecha {
  return `${normalizarMes(m)}-${String(diaInicio).padStart(2, '0')}`;
}

/** Último día que cubre el periodo `m` pagado: el día D del mes siguiente, inclusive (D-8). */
export function finPeriodo(m: Mes, diaInicio: number): Fecha {
  return inicioPeriodo(siguienteMes(m), diaInicio);
}
