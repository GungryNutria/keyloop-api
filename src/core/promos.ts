import { esFecha, type Fecha } from './meses';
import { esMetodoCaja, METODOS_CAJA } from './metodos-pago';
import type { Metodo, MetodoCaja } from './tipos';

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
  /**
   * Métodos de pago de caja con los que aplica (al menos uno, sin repetir, en el orden de `METODOS_CAJA`). El pago en línea
   * (`en_linea`) nunca lleva promo y no es opción.
   */
  metodos: readonly MetodoCaja[];
}

/**
 * Métodos con los que aplica cada promo cuando no hay fila o la web no los manda al crearla (decisión del Chief, 2026-12-29): el mes de
 * regalo no aplica con tarjeta; el porta TAG gratis aplica con los tres (como antes). La migración `1797279900000-promo-metodos` deja
 * los mismos valores en las filas que ya existían.
 */
export const METODOS_PROMO_OMISION: Readonly<Record<TipoPromo, readonly MetodoCaja[]>> = {
  mes_regalo: ['efectivo', 'transferencia'],
  porta_tag_gratis: [...METODOS_CAJA],
};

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
 * Métodos con los que la promo aplica en `fecha`: los suyos si está vigente (`promoVigente`), ninguno si no. Es lo que lleva el
 * contexto del cobro (`ContextoCobro.mesRegalo` y `.portaTagGratis`).
 */
export function metodosVigentes(promo: Promo | null | undefined, fecha: Fecha): readonly MetodoCaja[] {
  return promo && promoVigente(promo, fecha) ? promo.metodos : [];
}

/** Si una promo con esos métodos aplica a un cobro con `metodo`. El pago en línea nunca la lleva. */
export function aplicaConMetodo(metodos: readonly MetodoCaja[], metodo: Metodo): boolean {
  return metodo !== 'en_linea' && metodos.includes(metodo);
}

/**
 * Meses que cobra la anualidad (spec 024): 11 si el mes de regalo aplica hoy con el método del cobro, 12 si no. `metodosMesRegalo` son
 * los métodos con los que aplica hoy (`metodosVigentes`; vacío si está apagada o fuera de fechas). Por omisión acepta efectivo y
 * transferencia: con tarjeta cobra 12 (decisión del Chief, 2026-12-29). El pago en línea (`en_linea`) cobra siempre 12.
 */
export function mesesCobradosAnualidad(metodo: Metodo, metodosMesRegalo: readonly MetodoCaja[]): number {
  return aplicaConMetodo(metodosMesRegalo, metodo) ? MESES_ANUALIDAD - 1 : MESES_ANUALIDAD;
}

/**
 * Normaliza y valida los métodos de una promo: al menos uno, solo de caja (`efectivo`, `tarjeta`, `transferencia`), sin repetir. Sale en
 * el orden de `METODOS_CAJA`. Una promo sin métodos no aplicaría nunca: para eso está el switch, así que se rechaza.
 */
export function normalizarMetodosPromo(metodos: readonly string[]): { metodos: MetodoCaja[] } | { mensaje: string } {
  if (metodos.length === 0) return { mensaje: 'Marca al menos un método de pago; para que no aplique, apaga la promo.' };
  if (metodos.some((m) => !esMetodoCaja(m)) || new Set(metodos).size !== metodos.length) {
    return { mensaje: 'Los métodos de pago deben ser efectivo, tarjeta o transferencia, sin repetir.' };
  }
  return { metodos: METODOS_CAJA.filter((m) => metodos.includes(m)) };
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
