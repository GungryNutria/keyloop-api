/** Texto en minúsculas, sin acentos, con espacios colapsados. */
export function normalizarTexto(x: string): string {
  return x
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

const PREFIJO_EDIFICIO = /^(torre|edificio|edif\.?|bloque)\s+/;
const PREFIJO_INTERIOR = /^(departamento|depto\.?|dpto\.?|casa|interior|int\.?|numero|num\.?|no\.?|#)\s*/;

/** Quita el prefijo descriptivo y, del interior, los ceros a la izquierda. [P] */
export function normalizarEdificio(x: string): string {
  return normalizarTexto(x).replace(PREFIJO_EDIFICIO, '');
}

export function normalizarInterior(x: string): string {
  const t = normalizarTexto(x).replace(PREFIJO_INTERIOR, '');
  return t.replace(/^0+(?=\d)/, '');
}

export interface CalleCatalogo {
  nombreNorm: string;
  claveCorta: string;
}

export interface UnidadCruda {
  calle: string;
  edificio?: string;
  interior: string;
}

export type UnidadNormalizada =
  | { ok: true; calleNorm: string; edificioNorm: string; interiorNorm: string; clave: string }
  | { ok: false; motivo: 'CALLE_NO_ENCONTRADA' | 'INTERIOR_VACIO' };

/** La clave es `<clave_calle>-<edificio>-<interior>` en mayúsculas, como `UNO-B-204`; sin edificio se omite. */
export function claveUnidad(claveCalle: string, edificioNorm: string, interiorNorm: string): string {
  return [claveCalle, edificioNorm, interiorNorm]
    .filter((p) => p !== '')
    .map((p) => p.replace(/\s+/g, '').toUpperCase())
    .join('-');
}

/** Lo que se deriva del domicilio de una casa: la única regla para su `clave` y su `busqueda`. */
export function derivarUnidad(calle: { nombre: string; claveCorta: string }, edificio: string | null | undefined, interior: string): { clave: string; busqueda: string } {
  const edificioNorm = normalizarEdificio(edificio ?? '');
  const interiorNorm = normalizarInterior(interior);
  return { clave: claveUnidad(calle.claveCorta, edificioNorm, interiorNorm), busqueda: normalizarTexto(`${calle.nombre} ${edificioNorm} ${interiorNorm}`) };
}

/** Clave corta de una calle nueva: las primeras 10 letras o números de su nombre, con un número al final si ya la usa otra (PROLJACARA, PROLJACAR2). */
export function claveCortaLibre(nombre: string, usadas: ReadonlySet<string>): string {
  const base = normalizarTexto(nombre).replace(/[^a-z0-9]/g, '').toUpperCase().slice(0, 10) || 'CALLE';
  let clave = base;
  for (let n = 2; usadas.has(clave); n++) clave = base.slice(0, 10 - String(n).length) + n;
  return clave;
}

export function normalizarUnidad(u: UnidadCruda, calles: readonly CalleCatalogo[]): UnidadNormalizada {
  const calleNorm = normalizarTexto(u.calle);
  const calle = calles.find((c) => c.nombreNorm === calleNorm);
  if (!calle) return { ok: false, motivo: 'CALLE_NO_ENCONTRADA' };
  const interiorNorm = normalizarInterior(u.interior);
  if (interiorNorm === '') return { ok: false, motivo: 'INTERIOR_VACIO' };
  const edificioNorm = normalizarEdificio(u.edificio ?? '');
  return { ok: true, calleNorm, edificioNorm, interiorNorm, clave: claveUnidad(calle.claveCorta, edificioNorm, interiorNorm) };
}
