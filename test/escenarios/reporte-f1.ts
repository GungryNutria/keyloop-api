/**
 * Escenario del reporte de cierre (spec 012) con las cifras F1 del diseño (T-2, `docs/diseno/010-012/_generar.py`, frames 14 a 20).
 * Datos ficticios. Día del reporte: lun 14 dic 2026, Demo Norte, datos desde el 1 oct 2026. Centavos.
 * - Antes del cierre: DÍA, MTD y YTD de `_generar.py`; 18 tickets el día 14 en 8 horas y 4 gastos (el 13 cancelado antes del cierre).
 * - Después del cierre (D-8): se anula el ticket 1287 (efectivo $600.00, el único de las 18:00) y se cancela el gasto 15 ($645.50).
 */

import type { EntradaReporte } from '../../src/modulos/reportes/armar';

export type MetodoF1 = 'efectivo' | 'tarjeta' | 'transferencia';

export const FECHA = '2026-12-14';
export const DIA = { efectivo: 685_000, tarjeta: 360_000, transferencia: 480_000 };
export const MTD = { efectivo: 7_124_000, tarjeta: 4_839_000, transferencia: 6_280_000 };
export const YTD = { efectivo: 26_891_500, tarjeta: 13_148_000, transferencia: 17_620_500 };
export const G_DIA = 232_550;
export const GASTO_MES = { '2026-10': 6_124_000, '2026-11': 7_291_500, '2026-12': 2_411_850 };
export const SALDO_INICIAL = 421_530;
export const ESPERADO = SALDO_INICIAL + DIA.efectivo - G_DIA;
export const CONTADO = ESPERADO - 5_000;
export const RETIRO = 600_000;
export const FOLIO_ANULADO = 1287;
export const FOLIO_GASTO_CANCELADO = 15;

/** Recaudación de los días 1 a 13 de diciembre (efectivo, tarjeta, transferencia); el 12 absorbe la diferencia con el MTD. */
const BASE: Record<number, [number, number, number]> = {
  1: [520_000, 310_000, 450_000], 2: [480_000, 290_000, 400_000], 3: [610_000, 350_000, 520_000], 4: [450_000, 300_000, 380_000],
  5: [700_000, 410_000, 600_000], 6: [0, 0, 0], 7: [650_000, 420_000, 560_000], 8: [590_000, 380_000, 490_000],
  9: [530_000, 330_000, 470_000], 10: [480_000, 350_000, 450_000], 11: [560_000, 400_000, 520_000], 13: [0, 0, 0],
};
const METODOS: MetodoF1[] = ['efectivo', 'tarjeta', 'transferencia'];
BASE[12] = METODOS.map((m, i) => MTD[m] - DIA[m] - Object.values(BASE).reduce((s, v) => s + v[i], 0)) as [number, number, number];

export interface TicketF1 {
  /** Hora local de la privada `AAAA-MM-DD HH:MM`. */
  local: string;
  metodo: MetodoF1;
  centavos: number;
  /** Índice del titular (0..15); 0 para los días que no son el del reporte. */
  titular: number;
  folio: number;
}

/** Los 18 tickets del día 14 por hora (`_generar.py` HORAS): 17 de 15 titulares distintos más el 1287 de las 18:00. */
const DEL_DIA: [hora: string, metodo: MetodoF1, centavos: number, titular: number][] = [
  ['08:05', 'efectivo', 100_000, 1], ['08:40', 'efectivo', 85_000, 2],
  ['09:10', 'transferencia', 80_000, 3], ['09:25', 'transferencia', 80_000, 4], ['09:50', 'transferencia', 80_000, 1],
  ['10:15', 'efectivo', 60_000, 5],
  ['11:05', 'tarjeta', 90_000, 6], ['11:20', 'tarjeta', 90_000, 7], ['11:35', 'tarjeta', 90_000, 8], ['11:55', 'tarjeta', 90_000, 2],
  ['13:10', 'efectivo', 95_000, 9], ['13:45', 'efectivo', 95_000, 10],
  ['16:00', 'transferencia', 120_000, 11], ['16:20', 'transferencia', 120_000, 12], ['16:40', 'efectivo', 10_000, 13],
  ['17:10', 'efectivo', 90_000, 14], ['17:30', 'efectivo', 90_000, 15],
  ['18:20', 'efectivo', 60_000, 16],
];

export function ticketsF1(): TicketF1[] {
  let folio = 1000;
  const t: TicketF1[] = [];
  // Octubre y noviembre: el YTD previo a diciembre, repartido en dos tickets por método (el primero, el 1 oct: `datosDesde`).
  for (const m of METODOS) {
    const previo = YTD[m] - MTD[m];
    const oct = Math.floor(previo / 2);
    t.push({ local: '2026-10-01 10:00', metodo: m, centavos: oct, titular: 0, folio: ++folio });
    t.push({ local: '2026-11-16 10:00', metodo: m, centavos: previo - oct, titular: 0, folio: ++folio });
  }
  for (let d = 1; d <= 13; d++) {
    METODOS.forEach((m, i) => {
      if (BASE[d][i] > 0) t.push({ local: `2026-12-${String(d).padStart(2, '0')} 10:00`, metodo: m, centavos: BASE[d][i], titular: 0, folio: ++folio });
    });
  }
  folio = FOLIO_ANULADO - DEL_DIA.length;
  for (const [hora, metodo, centavos, titular] of DEL_DIA) t.push({ local: `${FECHA} ${hora}`, metodo, centavos, titular, folio: ++folio });
  return t;
}

export interface GastoF1 {
  local: string;
  folio: number;
  centavos: number;
  concepto: string;
  autorizo: string | null;
  /** Usuario de F1 que lo registró. */
  usuario: 'caja.norte' | 'super.norte';
  /** Estado antes del cierre. */
  estado: 'registrado' | 'cancelado';
}

export function gastosF1(): GastoF1[] {
  return [
    { local: '2026-10-01 11:00', folio: 1, centavos: GASTO_MES['2026-10'], concepto: 'Gastos de octubre', autorizo: 'Administración', usuario: 'super.norte', estado: 'registrado' },
    { local: '2026-11-16 11:00', folio: 2, centavos: GASTO_MES['2026-11'], concepto: 'Gastos de noviembre', autorizo: 'Administración', usuario: 'super.norte', estado: 'registrado' },
    { local: '2026-12-03 11:00', folio: 3, centavos: GASTO_MES['2026-12'] - G_DIA, concepto: 'Gastos del 1 al 13 de diciembre', autorizo: null, usuario: 'super.norte', estado: 'registrado' },
    { local: `${FECHA} 08:31`, folio: 13, centavos: 32_000, concepto: 'Focos para la caseta', autorizo: null, usuario: 'caja.norte', estado: 'cancelado' },
    { local: `${FECHA} 09:12`, folio: 14, centavos: 18_000, concepto: 'Garrafones de agua', autorizo: 'Administración', usuario: 'caja.norte', estado: 'registrado' },
    { local: `${FECHA} 12:05`, folio: 15, centavos: 64_550, concepto: 'Material de limpieza', autorizo: null, usuario: 'caja.norte', estado: 'registrado' },
    { local: `${FECHA} 17:40`, folio: 16, centavos: 150_000, concepto: 'Pago de jardinería (quincena)', autorizo: 'Administración', usuario: 'super.norte', estado: 'registrado' },
  ];
}

/** Cifras esperadas del reporte en vivo (frames 14 y 17 a 19), ya con la anulación y la cancelación posteriores al cierre. */
export const ESPERADO_F1 = {
  dia: { efectivo: 625_000, tarjeta: 360_000, transferencia: 480_000, gastos: 168_000 },
  mtd: { efectivo: 7_064_000, tarjeta: 4_839_000, transferencia: 6_280_000, gastos: 2_347_300 },
  ytd: { efectivo: 26_831_500, tarjeta: 13_148_000, transferencia: 17_620_500, gastos: 15_762_800 },
  /** % por método (décimas): DÍA 42.7 + 24.6 + 32.8 = 100.1 (UX-D16). */
  pctDia: [427, 246, 328],
  pctMtd: [388, 266, 345],
  pctYtd: [466, 228, 306],
  gastoMes: { '2026-10': [6_124_000, 389], '2026-11': [7_291_500, 463], '2026-12': [2_347_300, 149] },
  recaudacion: { 12: [869_000, 939_000, 960_000, 152], 14: [625_000, 360_000, 480_000, 81], total: 18_183_000 },
  // Spec 037 sustituye D-11: 17 tickets en caja ÷ 10 horas de reloj (8 a 17, con la 12, 14 y 15 vacías) = 1.7; `horasConActividad` sigue siendo 7.
  productividad: { clientesAtendidos: 15, tickets: 17, horasConActividad: 7, ticketsEnCaja: 17, horasDeReloj: 10, primeraHora: 8, ultimaHora: 17, ticketsPorHoraDecimas: 17, ticketPromedioCentavos: 86_176 },
  caja: { saldoInicial: SALDO_INICIAL, efectivo: DIA.efectivo, gastos: G_DIA, retiro: RETIRO, saldoCalculado: ESPERADO - RETIRO, contado: CONTADO, diferencia: -5_000, posteriores: 2, efecto: 4_550 },
} as const;

/** Los agregados que darían las consultas SQL para el escenario F1, ya con los movimientos posteriores al cierre (D-8). */
export function entradaF1(opciones: { cerrado?: boolean; fecha?: string } = {}): EntradaReporte {
  const fecha = opciones.fecha ?? FECHA;
  const tickets = ticketsF1().filter((t) => t.folio !== FOLIO_ANULADO && t.local.slice(0, 10) <= fecha);
  const gastos = gastosF1().map((g) => (g.folio === FOLIO_GASTO_CANCELADO ? { ...g, estado: 'cancelado' as const } : g)).filter((g) => g.local.slice(0, 10) <= fecha);
  const ingresos = new Map<string, { fecha: string; metodo: 'efectivo' | 'tarjeta' | 'transferencia'; centavos: number; tickets: number }>();
  for (const t of tickets) {
    const k = `${t.local.slice(0, 10)}|${t.metodo}`;
    const x = ingresos.get(k) ?? { fecha: t.local.slice(0, 10), metodo: t.metodo, centavos: 0, tickets: 0 };
    ingresos.set(k, { ...x, centavos: x.centavos + t.centavos, tickets: x.tickets + 1 });
  }
  const gastosDia = new Map<string, number>();
  for (const g of gastos) if (g.estado === 'registrado') gastosDia.set(g.local.slice(0, 10), (gastosDia.get(g.local.slice(0, 10)) ?? 0) + g.centavos);
  const delDia = tickets.filter((t) => t.local.startsWith(fecha));
  const ticketsDelDia = delDia.map((t) => ({
    folio: t.folio, hora: t.local.slice(11, 16), titularId: `titular-${t.titular}`, titularNombre: `Titular Reporte ${t.titular}`, rangos: [], conceptos: [] as ('nuevo_tag' | 'porta_tag' | 'reposicion')[],
    metodo: t.metodo, totalCentavos: t.centavos, ticketCentavos: t.centavos, saldoAplicadoCentavos: 0, sustituyeFolio: null, anulado: false,
  }));
  const c = ESPERADO_F1.caja;
  return {
    fecha,
    hoy: FECHA,
    privada: { id: 'p', nombre: 'Demo Norte' },
    empresa: 'InnovAccess',
    zonaHoraria: 'America/Monterrey',
    metodosActivos: ['efectivo', 'tarjeta'],
    datosDesde: '2026-10-01',
    ingresosPorDia: [...ingresos.values()],
    gastosPorDia: [...gastosDia].map(([f, centavos]) => ({ fecha: f, centavos })),
    ticketsDelDia,
    ajustes: [],
    gastosDelDia: gastos
      .filter((g) => g.local.startsWith(fecha))
      .reverse()
      .map((g) => ({ folio: g.folio, hora: g.local.slice(11), concepto: g.concepto, autorizo: g.autorizo, registradoPor: { id: g.usuario, nombre: g.usuario }, estado: g.estado, montoCentavos: g.centavos })),
    efectivoEnCaja:
      opciones.cerrado === false
        ? null
        : {
            cerradoPor: { id: 's', nombre: 'super.norte' }, cerradoEn: '2026-12-15T03:03:00.000Z', horaCierre: '21:03',
            saldoInicialCentavos: c.saldoInicial, efectivoCobradoCentavos: c.efectivo, gastosEfectivoCentavos: c.gastos, retiroBancoCentavos: c.retiro,
            saldoCalculadoCentavos: c.saldoCalculado, ajusteSaldoCentavos: 0, correccionesCentavos: 0, correcciones: 0, original: null, saldoInicialCorregido: null, saldoAContinuarCentavos: c.saldoCalculado, contadoCentavos: c.contado,
            diferenciaCentavos: c.diferencia, movimientosPosteriores: c.posteriores, efectoPosteriorCentavos: c.efecto,
          },
  };
}
