import type { Centavos } from './dinero';
import { Fecha, Mes, normalizarMes } from './meses';
import type { Metodo, TipoTitular } from './tipos';

export interface Tarifa {
  id?: string;
  vigenteDesde: Fecha;
  mensualResidente: Centavos;
  mensualProveedor: Centavos;
  mensualPersonalEspecial: Centavos;
  cicloEscolar: Centavos;
  nuevoTag: Centavos;
  reposicion: Centavos;
  portaTag: Centavos;
  /** Meses que se cobran en la anualidad (11). */
  anualidadMesesCobrados: number;
  /** Si la anualidad pagada con tarjeta pierde la promoción. */
  anualidadTarjetaSinPromo: boolean;
  ivaBp: number;
}

export interface Ciclo {
  id?: string;
  nombre: string;
  inicio: Fecha;
  fin: Fecha;
}

/** La versión vigente es la última con `vigenteDesde <= fecha` (REQ-94). */
export function tarifaVigente(tarifas: readonly Tarifa[], fecha: Fecha): Tarifa | undefined {
  return tarifas
    .filter((t) => t.vigenteDesde <= fecha)
    .reduce<Tarifa | undefined>((mejor, t) => (!mejor || t.vigenteDesde > mejor.vigenteDesde ? t : mejor), undefined);
}

/** Mensualidad del tipo, o null si no se cobra por mes (escolar va por ciclo; visita no paga). */
export function precioMensual(tarifa: Tarifa, tipo: TipoTitular): Centavos | null {
  switch (tipo) {
    case 'residente':
      return tarifa.mensualResidente;
    case 'proveedor':
      return tarifa.mensualProveedor;
    case 'personal_especial':
      return tarifa.mensualPersonalEspecial;
    default:
      return null;
  }
}

/** Meses que se cobran en una anualidad (REQ-59): 12 con tarjeta (si pierde promoción) o "sin promoción". */
export function mesesCobradosAnualidad(tarifa: Tarifa, metodo: Metodo, sinPromocion: boolean): number {
  const pierde = sinPromocion || (metodo === 'tarjeta' && tarifa.anualidadTarjetaSinPromo);
  return pierde ? 12 : tarifa.anualidadMesesCobrados;
}

/**
 * Ciclo propuesto (REQ-96): el que está en curso o, si ya está pagado, el siguiente.
 * Si ninguno cubre la fecha ni viene después, devuelve undefined (el cobro se rechaza con SIN_CICLO).
 */
export function cicloPropuesto(ciclos: readonly Ciclo[], hoy: Fecha, pagadoHasta: Mes | Fecha | null): Ciclo | undefined {
  const pagado = pagadoHasta === null ? null : normalizarMes(pagadoHasta);
  return [...ciclos]
    .sort((a, b) => a.inicio.localeCompare(b.inicio))
    .find((c) => c.fin >= hoy && (pagado === null || normalizarMes(c.fin) > pagado));
}
