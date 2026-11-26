/** Todo el dinero va en centavos enteros; los porcentajes, en puntos base (1 % = 100). */
export type Centavos = number;

/** monto × bp / 10,000, redondeado al centavo con la mitad hacia arriba (montos no negativos). */
export function aplicarBp(monto: Centavos, bp: number): Centavos {
  if (!Number.isSafeInteger(monto) || monto < 0) throw new RangeError('monto debe ser un entero de centavos no negativo');
  if (!Number.isSafeInteger(bp) || bp < 0) throw new RangeError('bp debe ser un entero no negativo');
  return Math.floor((monto * bp + 5000) / 10000);
}

/** IVA sobre el total sin IVA. */
export function ivaCentavos(baseSinIva: Centavos, ivaBp: number): Centavos {
  return aplicarBp(baseSinIva, ivaBp);
}
