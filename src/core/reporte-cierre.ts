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
  /** Spec 037: titulares distintos con ticket vigente en la hora. No se suma entre horas. */
  clientes: number;
}

export interface Productividad {
  /** Spec 037: todas las horas de `primeraHora` a `ultimaHora` (las vacías en cero) y la hora de un pago en línea fuera de ese rango. */
  horas: HoraProductividad[];
  totalTickets: number;
  totalCentavos: Centavos;
  /** Horas con al menos un ticket (en caja o en línea). Ya no es el denominador de `ticketsPorHoraDecimas` (spec 037). */
  horasConActividad: number;
  /** Spec 037: tickets cobrados en caja (todos menos los de `en_linea`): el numerador de `ticketsPorHoraDecimas`. */
  ticketsEnCaja: number;
  /** Spec 037: `ultimaHora - primeraHora + 1`, vacías incluidas; 0 si no hubo cobros en caja. El denominador de `ticketsPorHoraDecimas`. */
  horasDeReloj: number;
  /** Spec 037: primera hora con un cobro en caja; nula si no hubo. Un pago en línea no la fija. */
  primeraHora: number | null;
  /** Spec 037: última hora con un cobro en caja; nula si no hubo. Un pago en línea no la fija. */
  ultimaHora: number | null;
  ticketsPorHoraDecimas: number;
  ticketPromedioCentavos: Centavos;
  clientesAtendidos: number;
}

/**
 * R-5/D-2 y spec 037: productividad del día por hora local.
 * - **Rango** (sustituye a D-11 de la 012): de la primera a la última hora con al menos un cobro EN CAJA (todo método menos `en_linea`),
 *   contando las horas vacías. Un pago en línea no fija el rango, así que uno de madrugada no baja el promedio.
 * - **Tickets por hora** = tickets en caja ÷ horas del rango, un decimal. Los tickets en línea no entran al numerador: la cifra mide la
 *   caja. Un día sin cobros en caja (aunque haya pagos en línea) da 0, sin dividir entre cero; un solo cobro da 1.0.
 * - **`horas`**: todas las del rango (en cero si están vacías) y, además, la hora propia de un pago en línea fuera del rango; ascendentes.
 * - Ticket promedio con centavos sobre todos los tickets. `ticketsEnLinea` por omisión es 0 (la hora entera es de caja).
 */
export function productividadPorHora(
  horas: readonly { hora: number; tickets: number; totalCentavos: Centavos; clientes: number; ticketsEnLinea?: number }[],
  clientesAtendidos: number,
): Productividad {
  enteroNoNegativo('clientesAtendidos', clientesAtendidos);
  const vistas = new Set<number>();
  const datos = new Map<number, { tickets: number; totalCentavos: Centavos; clientes: number }>();
  let primeraHora: number | null = null;
  let ultimaHora: number | null = null;
  let ticketsEnCaja = 0;
  for (const h of horas) {
    if (!Number.isInteger(h.hora) || h.hora < 0 || h.hora > 23) throw new RangeError(`hora inválida: ${h.hora}`);
    if (vistas.has(h.hora)) throw new RangeError(`hora repetida: ${h.hora}`);
    vistas.add(h.hora);
    enteroNoNegativo('tickets', h.tickets);
    enteroNoNegativo('totalCentavos', h.totalCentavos);
    enteroNoNegativo('clientes', h.clientes);
    const enLinea = h.ticketsEnLinea ?? 0;
    enteroNoNegativo('ticketsEnLinea', enLinea);
    if (enLinea > h.tickets) throw new RangeError(`hora ${h.hora} con más tickets en línea que tickets`);
    if (h.tickets === 0 && (h.totalCentavos !== 0 || h.clientes !== 0)) throw new RangeError(`hora ${h.hora} con dinero o clientes y sin tickets`);
    if (h.tickets === 0) continue;
    datos.set(h.hora, { tickets: h.tickets, totalCentavos: h.totalCentavos, clientes: h.clientes });
    if (h.tickets > enLinea) {
      ticketsEnCaja += h.tickets - enLinea;
      primeraHora = primeraHora === null ? h.hora : Math.min(primeraHora, h.hora);
      ultimaHora = ultimaHora === null ? h.hora : Math.max(ultimaHora, h.hora);
    }
  }
  const enRango = (hora: number): boolean => primeraHora !== null && ultimaHora !== null && hora >= primeraHora && hora <= ultimaHora;
  const filas: HoraProductividad[] = [];
  for (let hora = 0; hora <= 23; hora++) {
    const d = datos.get(hora);
    if (!d && !enRango(hora)) continue;
    const { tickets, totalCentavos, clientes } = d ?? { tickets: 0, totalCentavos: 0, clientes: 0 };
    filas.push({ hora, tickets, totalCentavos, ticketPromedioCentavos: promedioCentavos(totalCentavos, tickets), clientes });
  }
  const totalTickets = filas.reduce((s, h) => s + h.tickets, 0);
  const totalCentavos = filas.reduce((s, h) => s + h.totalCentavos, 0);
  const horasDeReloj = primeraHora === null || ultimaHora === null ? 0 : ultimaHora - primeraHora + 1;
  return {
    horas: filas,
    totalTickets,
    totalCentavos,
    horasConActividad: datos.size,
    ticketsEnCaja,
    horasDeReloj,
    primeraHora,
    ultimaHora,
    ticketsPorHoraDecimas: promedioDecimas(ticketsEnCaja, horasDeReloj),
    ticketPromedioCentavos: promedioCentavos(totalCentavos, totalTickets),
    clientesAtendidos,
  };
}

/** Un ticket vigente del día tal como sale de `ticketsDelDia` (solo lo que necesita la productividad). */
export interface TicketParaProductividad {
  /** Hora local, 0..23. */
  hora: number;
  titularId: string;
  metodo: Metodo;
  totalCentavos: Centavos;
}

/**
 * Spec 037 (mitigación del §4 del T-0): horas y clientes del día salen de la MISMA lista de tickets que «Ingresos del día», así que la
 * tabla por hora, el total de clientes y los ingresos del día no pueden descuadrarse entre sí aunque entre un cobro mientras se arma.
 * Clientes por hora = titulares distintos de esa hora; `clientesAtendidos` = titulares distintos del día (no la suma de las horas).
 */
export function horasDeTickets(tickets: readonly TicketParaProductividad[]): {
  horas: { hora: number; tickets: number; totalCentavos: Centavos; clientes: number; ticketsEnLinea: number }[];
  clientesAtendidos: number;
} {
  const porHora = new Map<number, { tickets: number; totalCentavos: Centavos; titulares: Set<string>; ticketsEnLinea: number }>();
  const dia = new Set<string>();
  for (const t of tickets) {
    const h = porHora.get(t.hora) ?? { tickets: 0, totalCentavos: 0, titulares: new Set<string>(), ticketsEnLinea: 0 };
    h.tickets += 1;
    h.totalCentavos += t.totalCentavos;
    h.titulares.add(t.titularId);
    if (t.metodo === 'en_linea') h.ticketsEnLinea += 1;
    porHora.set(t.hora, h);
    dia.add(t.titularId);
  }
  return {
    horas: [...porHora].map(([hora, h]) => ({ hora, tickets: h.tickets, totalCentavos: h.totalCentavos, clientes: h.titulares.size, ticketsEnLinea: h.ticketsEnLinea })),
    clientesAtendidos: dia.size,
  };
}
