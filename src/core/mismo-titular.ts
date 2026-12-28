import { normalizarTexto } from './unidad';

/**
 * Al importar, si una fila con clave desconocida trae un TAG que ya es de alguien (spec 047): ¿es esa persona con el nombre corregido, u otra? Con duda es
 * otra: queda en su propia ficha y solo se mueve el TAG.
 */
export interface Persona {
  nombre: string;
  tipo: string;
  /** Diez dígitos, sin el provisional; nulo si no tiene. */
  celular: string | null;
}

const PARTICULAS = new Set(['de', 'del', 'la', 'las', 'los', 'y']);
const palabras = (nombre: string): string[] => normalizarTexto(nombre).split(/[^\p{L}\p{N}]+/u).filter((p) => p !== '' && !PARTICULAS.has(p));

/** Una letra cambiada, de más o de menos. */
function aUnaLetra(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  const [x, y] = [a.slice(i), b.slice(i)];
  return x.slice(1) === y.slice(1) || x.slice(1) === y || x === y.slice(1);
}

/** «Mario» y «María», «Luis» y «Luisa»: una letra, pero son nombres de dos personas, no un error al escribir. */
const soloCambiaElGenero = (a: string, b: string): boolean => {
  const [corta, larga] = a.length <= b.length ? [a, b] : [b, a];
  if (corta.length < larga.length) return larga === `${corta}a`;
  return corta.slice(0, -1) === larga.slice(0, -1) && /[aeo]$/.test(corta) && /[aeo]$/.test(larga);
};

const mismaPalabra = (a: string, b: string): boolean => a === b || (a.length >= 4 && b.length >= 4 && aUnaLetra(a, b) && !soloCambiaElGenero(a, b));

/** Cuántas palabras de `a` están en `b`; cada una de `b` cuenta una sola vez. */
function enComun(a: readonly string[], b: readonly string[]): number {
  const libres = [...b];
  // Primero las idénticas: una parecida no debe quitarle la suya a otra.
  const pendientes = a.filter((p) => {
    const i = libres.indexOf(p);
    if (i >= 0) libres.splice(i, 1);
    return i < 0;
  });
  return a.length - pendientes.filter((p) => {
    const i = libres.findIndex((q) => mismaPalabra(p, q));
    if (i >= 0) libres.splice(i, 1);
    return i < 0;
  }).length;
}

/**
 * La misma persona si es del mismo tipo y: el nombre es igual (sin mayúsculas, acentos ni espacios); o un nombre contiene al otro, con dos palabras o más; o
 * tiene el mismo teléfono y el mismo nombre de pila. El teléfono, la casa o el apellido no bastan: una pareja o una familia los comparte.
 */
export function esMismoTitular(a: Persona, b: Persona): boolean {
  if (a.tipo !== b.tipo) return false;
  if (normalizarTexto(a.nombre) === normalizarTexto(b.nombre)) return true;
  const [x, y] = [palabras(a.nombre), palabras(b.nombre)];
  if (x.length === 0 || y.length === 0) return false;
  if (a.celular !== null && a.celular === b.celular && mismaPalabra(x[0], y[0])) return true;
  const [corto, largo] = x.length <= y.length ? [x, y] : [y, x];
  return corto.length >= 2 && enComun(corto, largo) === corto.length;
}

/** No se tomó como la misma, pero podría serlo: comparten el teléfono, una palabra o una inicial («J. Muñoz» y «Jorge Martínez»). Solo sirve para avisar. */
export function podriaSerLaMisma(a: Persona, b: Persona): boolean {
  if (a.celular !== null && a.celular === b.celular) return true;
  const [x, y] = [palabras(a.nombre), palabras(b.nombre)];
  return enComun(x, y) > 0 || x.some((p) => y.some((q) => (p.length === 1 || q.length === 1) && p[0] === q[0]));
}
