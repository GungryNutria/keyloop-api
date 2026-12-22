import type { Centavos } from './dinero';
import { venceEl } from './fechas-cobranza';
import { Fecha, Mes, sumarDias, sumarMesesFecha } from './meses';
import type { TipoTitular } from './tipos';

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
  ivaBp: number;
  /** Cuota mensual por casa (spec 008, R-3); sin ella, 0. */
  mensualUnidad?: Centavos;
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

/**
 * Si los TAGs de un titular de este tipo quedan sin cobro (REQ-54, REQ-109; spec 005, R-4): la visita nunca paga y el
 * personal especial solo si su precio vigente es $0. `tarifa` solo se lee para el personal especial (null: no se consultó).
 */
export function sinCobroDeTipo(tipo: TipoTitular, tarifa: Pick<Tarifa, 'mensualPersonalEspecial'> | null): boolean {
  if (tipo === 'visita_programada') return true;
  return tipo === 'personal_especial' && tarifa !== null && tarifa.mensualPersonalEspecial === 0;
}

/** Ciclo configurado que contiene la fecha (REQ-95: solo sirve para sugerir "Vigente hasta"). */
export function cicloQueContiene(ciclos: readonly Ciclo[], fecha: Fecha): Ciclo | undefined {
  return ciclos.find((c) => c.inicio <= fecha && fecha <= c.fin);
}

/**
 * El ciclo escolar de la privada (spec 028, S11): el que contiene hoy; si no, el próximo; si no, el último. Nulo si no hay ninguno.
 * Es la única regla: la usan `GET /ciclos/actual` y la sugerencia de «Vigente hasta».
 */
export function cicloDeLaPrivada<C extends Pick<Ciclo, 'inicio' | 'fin'>>(ciclos: readonly C[], hoy: Fecha): C | null {
  const orden = [...ciclos].sort((a, b) => a.inicio.localeCompare(b.inicio));
  return orden.find((c) => c.fin >= hoy) ?? orden[orden.length - 1] ?? null;
}

/** «2026-2027», o «2026» si empieza y termina el mismo año: el nombre que imprime el ticket. */
export function nombreDeCiclo(inicio: Fecha, fin: Fecha): string {
  const [a, b] = [inicio.slice(0, 4), fin.slice(0, 4)];
  return a === b ? a : `${a}-${b}`;
}

export interface RangoVigencia {
  /** Inicio de la nueva vigencia: el día siguiente al pagado hasta, u hoy si no tiene pago o ya venció. */
  inicio: Fecha;
  /** Primer día permitido para "Vigente hasta": posterior a hoy y al fin del pagado hasta actual. */
  min: Fecha;
  /** Último día permitido: el inicio más N meses (REQ-96). */
  max: Fecha;
}

/** Rango permitido de "Vigente hasta" de un TAG escolar (REQ-96); lo pagado acaba el día en que vence (spec 007, D-4, D-8). */
export function rangoVigenciaEscolar(pagadoHasta: Mes | Fecha | null, hoy: Fecha, topeMeses: number, diaInicio: number): RangoVigencia {
  const finPagado = pagadoHasta === null ? null : venceEl(pagadoHasta, diaInicio);
  const inicio = finPagado !== null && finPagado >= hoy ? sumarDias(finPagado, 1) : hoy;
  const base = finPagado !== null && finPagado > hoy ? finPagado : hoy;
  return { inicio, min: sumarDias(base, 1), max: sumarMesesFecha(inicio, topeMeses) };
}
