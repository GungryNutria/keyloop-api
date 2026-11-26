import type { Centavos } from './dinero';
import { Fecha, Mes, normalizarMes, sumarDias, sumarMesesFecha, ultimoDiaDelMes } from './meses';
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

/** Ciclo configurado que contiene la fecha (REQ-95: solo sirve para sugerir "Vigente hasta"). */
export function cicloQueContiene(ciclos: readonly Ciclo[], fecha: Fecha): Ciclo | undefined {
  return ciclos.find((c) => c.inicio <= fecha && fecha <= c.fin);
}

export interface RangoVigencia {
  /** Inicio de la nueva vigencia: el día siguiente al pagado hasta, u hoy si no tiene pago o ya venció. */
  inicio: Fecha;
  /** Primer día permitido para "Vigente hasta": posterior a hoy y al fin del pagado hasta actual. */
  min: Fecha;
  /** Último día permitido: el inicio más N meses (REQ-96). */
  max: Fecha;
}

/** Rango permitido de "Vigente hasta" de un TAG escolar (REQ-96). */
export function rangoVigenciaEscolar(pagadoHasta: Mes | Fecha | null, hoy: Fecha, topeMeses: number): RangoVigencia {
  const finPagado = pagadoHasta === null ? null : ultimoDiaDelMes(normalizarMes(pagadoHasta));
  const inicio = finPagado !== null && finPagado >= hoy ? sumarDias(finPagado, 1) : hoy;
  const base = finPagado !== null && finPagado > hoy ? finPagado : hoy;
  return { inicio, min: sumarDias(base, 1), max: sumarMesesFecha(inicio, topeMeses) };
}
