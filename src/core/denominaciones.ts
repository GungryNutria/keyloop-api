import type { Centavos } from './dinero';
import { ErrorNegocio } from './errores';

/** Billetes ($1000 a $20) y monedas ($10 a 50¢) de la caja, en centavos y de mayor a menor (spec 053, D4). No hay moneda de $20. */
export const DENOMINACIONES = [100_000, 50_000, 20_000, 10_000, 5_000, 2_000, 1_000, 500, 200, 100, 50] as const;

/** Tope de piezas por denominación (también en `suma_desglose()`): muy por encima de cualquier caja y lejos de perder precisión. */
export const MAX_PIEZAS = 99_999;

/** Piezas por denominación: la llave es la denominación en centavos. Solo trae las que no son 0; así se guarda en jsonb. */
export type Desglose = Readonly<Record<string, number>>;

export interface FilaDesglose {
  denominacionCentavos: Centavos;
  /** Con signo solo en un ajuste. */
  cantidad: number;
}

/** De la lista capturada al desglose: solo denominaciones del catálogo, sin repetir, con piezas enteras (negativas solo si `conSigno`). */
export function desgloseDe(campo: string, filas: readonly FilaDesglose[], conSigno = false): Desglose {
  const piezas = new Map<number, number>();
  for (const { denominacionCentavos: d, cantidad } of filas) {
    const invalido = (mensaje: string) => new ErrorNegocio('DESGLOSE_INVALIDO', mensaje, { campo, denominacionCentavos: d });
    if (!(DENOMINACIONES as readonly number[]).includes(d)) throw invalido('Esa denominación no existe.');
    if (piezas.has(d)) throw invalido('Una denominación viene repetida.');
    if (!Number.isInteger(cantidad) || Math.abs(cantidad) > MAX_PIEZAS || (cantidad < 0 && !conSigno)) throw invalido('La cantidad de billetes o monedas no es válida.');
    piezas.set(d, cantidad);
  }
  return Object.fromEntries([...piezas].filter(([, n]) => n !== 0));
}

export const piezasDe = (d: Desglose, denominacion: Centavos): number => d[String(denominacion)] ?? 0;

export const sumaDesglose = (d: Desglose): Centavos => DENOMINACIONES.reduce((s, x) => s + x * piezasDe(d, x), 0);

/** De mayor a menor denominación, sin las que están en 0. */
export const filasDesglose = (d: Desglose): FilaDesglose[] =>
  DENOMINACIONES.filter((x) => piezasDe(d, x) !== 0).map((x) => ({ denominacionCentavos: x, cantidad: piezasDe(d, x) }));

export const mismoDesglose = (a: Desglose, b: Desglose): boolean => DENOMINACIONES.every((x) => piezasDe(a, x) === piezasDe(b, x));

/** a + b por denominación, sin las que quedan en 0. */
export const sumarDesgloses = (a: Desglose, b: Desglose): Desglose =>
  Object.fromEntries(DENOMINACIONES.map((x) => [String(x), piezasDe(a, x) + piezasDe(b, x)] as const).filter(([, n]) => n !== 0));

/** a − b por denominación, sin las que quedan en 0. */
export const restarDesgloses = (a: Desglose, b: Desglose): Desglose =>
  Object.fromEntries(DENOMINACIONES.map((x) => [String(x), piezasDe(a, x) - piezasDe(b, x)] as const).filter(([, n]) => n !== 0));

/** Lo que queda en la caja por denominación: contado − retiro + ajuste (spec 053, R-4) + corrección (spec 057). */
export function saldoDesglose(contado: Desglose, retiro: Desglose | null, ajuste: Desglose | null, correccion?: Desglose | null): Desglose {
  const menos = Object.fromEntries(DENOMINACIONES.map((x) => [String(x), 0 - piezasDe(retiro ?? {}, x)]));
  return [menos, ajuste ?? {}, correccion ?? {}].reduce<Desglose>(sumarDesgloses, contado);
}
