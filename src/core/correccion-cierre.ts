import type { CifrasCierre } from './cierre';
import { desgloseDe, DENOMINACIONES, MAX_PIEZAS, mismoDesglose, piezasDe, saldoDesglose, sumaDesglose, sumarDesgloses, type Desglose, type FilaDesglose } from './denominaciones';
import type { Centavos } from './dinero';
import { ErrorNegocio } from './errores';

/**
 * Corregir un corte cerrado (spec 057). Puro. Un movimiento X de ese día que no se anotó cambia su saldo a continuar (+X) y, en el corte siguiente, el
 * saldo inicial y el esperado (+X) y la diferencia (−X). Ahí se detiene: el siguiente se contó, así que su saldo no depende del inicial.
 */
export type NoCorregible = 'sin_desglose' | 'siguiente_sin_desglose';

/** El saldo de un corte sin desglose sale del esperado (spec 011): el cambio seguiría de largo. */
export function noCorregible(corte: Pick<CifrasCierre, 'desglose'>, siguiente: Pick<CifrasCierre, 'desglose'> | null): NoCorregible | null {
  if (!corte.desglose) return 'sin_desglose';
  return siguiente && !siguiente.desglose ? 'siguiente_sin_desglose' : null;
}

/** Las piezas de una corrección: solo quitan o solo meten, y suman el monto. */
export function piezasDeCorreccion(centavos: Centavos, filas: readonly FilaDesglose[] | undefined): Desglose {
  const campo = 'desglose';
  const d = desgloseDe(campo, filas ?? [], true);
  const piezas = Object.values(d);
  if (piezas.length === 0) throw new ErrorNegocio('DESGLOSE_REQUERIDO', 'Escribe cuántos billetes o monedas se movieron.', { campo });
  if (piezas.some((n) => n > 0) && piezas.some((n) => n < 0)) {
    throw new ErrorNegocio('DESGLOSE_INVALIDO', 'Una corrección solo quita o solo mete dinero. Para cambiar unos billetes por otros, haz dos.', { campo });
  }
  const suma = sumaDesglose(d);
  if (suma !== centavos) throw new ErrorNegocio('DESGLOSE_NO_COINCIDE', 'La suma de billetes y monedas no coincide con el total.', { campo, desgloseCentavos: suma, declaradoCentavos: centavos });
  return d;
}

/** Las cifras del corte con una corrección más. `contado`, retiro y ajuste no cambian. */
export function corregirCorte(c: CifrasCierre, piezas: Desglose): CifrasCierre {
  if (!c.desglose) throw new ErrorNegocio('CORTE_SIN_DESGLOSE', 'Este corte no se puede corregir: se hizo antes de contar por billetes y monedas.');
  const { contado, retiro, ajuste } = c.desglose;
  const hay = saldoDesglose(contado, retiro, ajuste, c.correccion?.desglose);
  const denominaciones = DENOMINACIONES.filter((d) => piezasDe(hay, d) + piezasDe(piezas, d) < 0)
    .map((d) => ({ denominacionCentavos: d, enCaja: piezasDe(hay, d), correccion: piezasDe(piezas, d) }));
  if (denominaciones.length > 0) throw new ErrorNegocio('CORRECCION_MAYOR_QUE_SALDO', 'La corrección quita más billetes o monedas de los que quedaron en la caja.', { denominaciones });
  const desglose = sumarDesgloses(c.correccion?.desglose ?? {}, piezas);
  if (Object.values(desglose).some((n) => Math.abs(n) > MAX_PIEZAS)) {
    throw new ErrorNegocio('DESGLOSE_INVALIDO', 'Las correcciones de este corte suman demasiadas piezas de una denominación.', { campo: 'desglose' });
  }
  const x = sumaDesglose(piezas);
  return {
    ...c, saldoAContinuar: c.saldoAContinuar + x,
    correccion: mismoDesglose(desglose, {}) ? undefined : { centavos: (c.correccion?.centavos ?? 0) + x, desglose },
  };
}

/** El corte siguiente a uno corregido en `x`. */
export const recibirCorreccion = (c: CifrasCierre, x: Centavos): CifrasCierre => ({ ...c, saldoInicial: c.saldoInicial + x, esperado: c.esperado + x, diferencia: c.diferencia - x });

/** Quitar dinero de un corte pasado no deja la caja en negativo: `disponible` es lo que quedaba de ese dinero después de lo que ya salió. */
export function exigirEfectivo(quita: Centavos, disponible: Centavos): void {
  if (quita <= 0 || quita <= disponible) return;
  throw new ErrorNegocio('EFECTIVO_INSUFICIENTE', 'No se puede quitar tanto dinero: una parte ya se usó después.', { maximoCentavos: Math.max(0, disponible) });
}
