import type { Centavos } from './dinero';
import { esFecha, rangoMeses, type Fecha, type Mes } from './meses';
import { METODOS } from './metodos-pago';
import type { Metodo } from './tipos';

/**
 * Reporte de cierre (spec 012, D-2, D-3, R-1..R-5, R-7). Núcleo puro. El redondeo se hace una sola vez aquí:
 * porcentajes y promedios viajan en décimas enteras (`porcentajeDecimas`, `promedioDecimas`; 333 = 33.3) y el dinero
 * en centavos. La web y el PDF solo formatean.
 */

/** round(a / b) con la mitad hacia arriba, exacto con BigInt; enteros no negativos y b > 0. */
export function dividirRedondeando(a: bigint, b: bigint): number {
  return Number((2n * a + b) / (2n * b));
}

export function enteroNoNegativo(campo: string, x: number): void {
  if (!Number.isSafeInteger(x) || x < 0) throw new RangeError(`${campo} debe ser un entero no negativo`);
}

function entero(campo: string, x: number): void {
  if (!Number.isSafeInteger(x)) throw new RangeError(`${campo} debe ser un entero`);
}

/** Porcentaje de `parte` sobre `total` en décimas (33.333 % → 333; 12.05 % → 121). Total 0 → 0. */
export function porcentajeDecimas(parte: number, total: number): number {
  enteroNoNegativo('parte', parte);
  enteroNoNegativo('total', total);
  if (total === 0) return 0;
  return dividirRedondeando(BigInt(parte) * 1000n, BigInt(total));
}

/** Promedio `suma / cantidad` en décimas (12.05 → 121). Cantidad 0 → 0 (sin división entre cero). */
export function promedioDecimas(suma: number, cantidad: number): number {
  enteroNoNegativo('suma', suma);
  enteroNoNegativo('cantidad', cantidad);
  if (cantidad === 0) return 0;
  return dividirRedondeando(BigInt(suma) * 10n, BigInt(cantidad));
}

/** Promedio de dinero al centavo (ticket promedio, D-2). Cantidad 0 → 0. */
export function promedioCentavos(suma: Centavos, cantidad: number): Centavos {
  enteroNoNegativo('suma', suma);
  enteroNoNegativo('cantidad', cantidad);
  if (cantidad === 0) return 0;
  return dividirRedondeando(BigInt(suma), BigInt(cantidad));
}

export interface FilaConTotal<E extends string> {
  etiqueta: E;
  valores: Centavos[];
  total: Centavos;
}

export interface TablaConTotales<E extends string> {
  filas: FilaConTotal<E>[];
  totalesColumna: Centavos[];
  granTotal: Centavos;
}

/** R-1: fila y columna de total. Todas las filas con el mismo número de columnas; admite negativos (neto). */
export function tablaConTotales<E extends string>(filas: readonly { etiqueta: E; valores: readonly Centavos[] }[]): TablaConTotales<E> {
  const columnas = filas[0]?.valores.length ?? 0;
  const totalesColumna = new Array<Centavos>(columnas).fill(0);
  const conTotal = filas.map((f) => {
    if (f.valores.length !== columnas) throw new RangeError(`la fila ${f.etiqueta} no tiene ${columnas} columnas`);
    let total = 0;
    f.valores.forEach((v, i) => {
      entero(`${f.etiqueta}[${i}]`, v);
      total += v;
      totalesColumna[i] += v;
    });
    return { etiqueta: f.etiqueta, valores: [...f.valores], total };
  });
  return { filas: conTotal, totalesColumna, granTotal: totalesColumna.reduce((s, v) => s + v, 0) };
}

export interface SegmentoPago {
  metodo: Metodo;
  centavos: Centavos;
  porcentajeDecimas: number;
}

export interface FormaDePago {
  segmentos: SegmentoPago[];
  /** Gran total sobre el PIE: la suma exacta de sus segmentos (R-3). */
  granTotalCentavos: Centavos;
}

/** R-2/R-3: monto y % por método, en el orden fijo efectivo, tarjeta, transferencia, en línea (faltantes en cero). */
export function formaDePago(montos: Partial<Record<Metodo, Centavos>>): FormaDePago {
  const valores = METODOS.map((metodo) => {
    const centavos = montos[metodo] ?? 0;
    enteroNoNegativo(metodo, centavos);
    return { metodo, centavos };
  });
  const granTotalCentavos = valores.reduce((s, v) => s + v.centavos, 0);
  return { segmentos: valores.map((v) => ({ ...v, porcentajeDecimas: porcentajeDecimas(v.centavos, granTotalCentavos) })), granTotalCentavos };
}

export interface GastoMes {
  mes: Mes;
  centavos: Centavos;
  porcentajeDecimas: number;
}

/**
 * R-4: gasto YTD por mes, de enero al mes de `fecha` (meses sin gasto en cero), con el % de cada mes sobre el total YTD.
 * Cada % se redondea por separado: la suma da 100.0 ± redondeo (AC-3).
 */
export function gastoYtdPorMes(fecha: Fecha, montos: readonly { mes: Mes; centavos: Centavos }[]): { meses: GastoMes[]; totalCentavos: Centavos } {
  if (!esFecha(fecha)) throw new RangeError(`fecha inválida: ${fecha}`);
  const meses = rangoMeses(`${fecha.slice(0, 4)}-01`, Number(fecha.slice(5, 7)));
  const porMes = new Map<Mes, Centavos>();
  for (const m of montos) {
    if (!meses.includes(m.mes)) throw new RangeError(`mes fuera del año a la fecha: ${m.mes}`);
    if (porMes.has(m.mes)) throw new RangeError(`mes repetido: ${m.mes}`);
    enteroNoNegativo(m.mes, m.centavos);
    porMes.set(m.mes, m.centavos);
  }
  const totalCentavos = [...porMes.values()].reduce((s, v) => s + v, 0);
  return {
    meses: meses.map((mes) => {
      const centavos = porMes.get(mes) ?? 0;
      return { mes, centavos, porcentajeDecimas: porcentajeDecimas(centavos, totalCentavos) };
    }),
    totalCentavos,
  };
}

export interface HoraProductividad {
  /** Hora local de la privada, 0..23. */
  hora: number;
  tickets: number;
  totalCentavos: Centavos;
  ticketPromedioCentavos: Centavos;
}

export interface Productividad {
  horas: HoraProductividad[];
  totalTickets: number;
  totalCentavos: Centavos;
  /** Horas con al menos un ticket: base de tickets por hora. */
  horasConActividad: number;
  ticketsPorHoraDecimas: number;
  ticketPromedioCentavos: Centavos;
  clientesAtendidos: number;
}

/**
 * R-5/D-2: productividad del día por hora local. Tickets por hora = tickets / horas con actividad, un decimal;
 * ticket promedio con centavos. Un día sin tickets da ceros (AC-4). Las horas salen ordenadas y solo las que traen tickets.
 */
export function productividadPorHora(
  horas: readonly { hora: number; tickets: number; totalCentavos: Centavos }[],
  clientesAtendidos: number,
): Productividad {
  enteroNoNegativo('clientesAtendidos', clientesAtendidos);
  const vistas = new Set<number>();
  const filas = horas
    .map((h) => {
      if (!Number.isInteger(h.hora) || h.hora < 0 || h.hora > 23) throw new RangeError(`hora inválida: ${h.hora}`);
      if (vistas.has(h.hora)) throw new RangeError(`hora repetida: ${h.hora}`);
      vistas.add(h.hora);
      enteroNoNegativo('tickets', h.tickets);
      enteroNoNegativo('totalCentavos', h.totalCentavos);
      if (h.tickets === 0 && h.totalCentavos !== 0) throw new RangeError(`hora ${h.hora} con dinero y sin tickets`);
      return { hora: h.hora, tickets: h.tickets, totalCentavos: h.totalCentavos, ticketPromedioCentavos: promedioCentavos(h.totalCentavos, h.tickets) };
    })
    .filter((h) => h.tickets > 0)
    .sort((a, b) => a.hora - b.hora);
  const totalTickets = filas.reduce((s, h) => s + h.tickets, 0);
  const totalCentavos = filas.reduce((s, h) => s + h.totalCentavos, 0);
  return {
    horas: filas,
    totalTickets,
    totalCentavos,
    horasConActividad: filas.length,
    ticketsPorHoraDecimas: promedioDecimas(totalTickets, filas.length),
    ticketPromedioCentavos: promedioCentavos(totalCentavos, totalTickets),
    clientesAtendidos,
  };
}
