import { esFecha, type Fecha } from './meses';
import type { Metodo } from './tipos';

/**
 * Promos por privada (specs 024 y 033): `mes_regalo` (la anualidad cubre 12 meses y cobra 11) y `porta_tag_gratis` (cada TAG nuevo que
 * se vende en caja lleva su porta TAG en $0). Otros tipos se agregan como tipos nuevos (y en el CHECK `promos_tipo_ck`). El orden de
 * `TIPOS_PROMO` es el de `GET /promos`: la web anterior busca `mes_regalo` por tipo.
 */
export type TipoPromo = 'mes_regalo' | 'porta_tag_gratis';
export const TIPOS_PROMO: readonly TipoPromo[] = ['mes_regalo', 'porta_tag_gratis'];

export interface Promo {
  activa: boolean;
  /** Primer día en que aplica (inclusive); nulo = sin límite. */
  inicio: Fecha | null;
  /** Último día en que aplica (inclusive); nulo = sin límite. */
  fin: Fecha | null;
}

/** Meses que cubre la anualidad (y que cobra sin la promo). */
export const MESES_ANUALIDAD = 12;

/**
 * Si la promo aplica en `fecha` (la del cobro, en la zona de la privada; spec 024): encendida y con la fecha dentro de `inicio..fin`,
 * los dos bordes incluidos. Sin promo (sin fila), no aplica. Con el fin vencido el switch sigue encendido, pero ya no aplica (Q8).
 */
export function promoVigente(promo: Promo | null | undefined, fecha: Fecha): boolean {
  if (!esFecha(fecha)) throw new RangeError(`fecha inválida: ${fecha}`);
  if (!promo || !promo.activa) return false;
  if (promo.inicio !== null && fecha < promo.inicio) return false;
  if (promo.fin !== null && fecha > promo.fin) return false;
  return true;
}

/**
 * Meses que cobra la anualidad (spec 024): 11 con el mes de regalo vigente en la caja (efectivo, transferencia y tarjeta); el pago en
 * línea (`en_linea`) cobra siempre 12 (la pasarela no lleva la promo).
 */
export function mesesCobradosAnualidad(metodo: Metodo, mesRegaloVigente: boolean): number {
  return metodo !== 'en_linea' && mesRegaloVigente ? MESES_ANUALIDAD - 1 : MESES_ANUALIDAD;
}

/**
 * Meses de regalo de un renglón de ticket (spec 024, Q7): cubiertos − cobrados en el renglón `anual`; 0 en cualquier otro. Se deriva del
 * renglón congelado, nunca del switch actual: un ticket viejo con 11 de 12 sigue diciendo que llevó el mes de regalo.
 */
export function mesesDeRegalo(r: { tipo: string; mesesCubiertos?: number | null; mesesCobrados?: number | null }): number {
  if (r.tipo !== 'anual' || r.mesesCubiertos == null || r.mesesCobrados == null) return 0;
  return Math.max(0, r.mesesCubiertos - r.mesesCobrados);
}

/**
 * Piezas de porta TAG regaladas por un renglón (spec 033, D-2): `cantidad` en un renglón `porta_tag` con precio de tarifa mayor a cero e
 * importe 0; 0 en cualquier otro. Se deriva del renglón congelado, nunca del switch actual ni de la tarifa de hoy: un ticket viejo
 * sigue diciendo que regaló. Un porta TAG con tarifa en $0 sale en $0 pero no es regalo (no hay precio que regalar). Un descuento no lo
 * confunde: vive en el ticket y no toca el importe del renglón.
 */
export function piezasDeRegalo(r: { tipo: string; cantidad: number; precioUnitarioCentavos: number; importeCentavos: number }): number {
  return r.tipo === 'porta_tag' && r.precioUnitarioCentavos > 0 && r.importeCentavos === 0 ? r.cantidad : 0;
}

/** Validación de las fechas de una promo: cada una real (AAAA-MM-DD) y `inicio <= fin` si vienen las dos. Null si son válidas. */
export function errorFechasPromo(inicio: string | null, fin: string | null): { campo: 'inicio' | 'fin'; mensaje: string } | null {
  if (inicio !== null && !esFecha(inicio)) return { campo: 'inicio', mensaje: 'La fecha no es válida.' };
  if (fin !== null && !esFecha(fin)) return { campo: 'fin', mensaje: 'La fecha no es válida.' };
  if (inicio !== null && fin !== null && fin < inicio) return { campo: 'fin', mensaje: 'El fin no puede ser anterior al inicio.' };
  return null;
}
