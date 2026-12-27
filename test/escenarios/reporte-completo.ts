/**
 * Escenarios SINTÉTICOS del reporte de cierre completo (spec 037): día vacío, día normal y día pesado (mes de 31 días, 200 tickets, motivo
 * de 300 caracteres). Todo es inventado: nombres de pila combinados con apellidos y sufijos ficticios, folios y montos generados con una
 * congruencia lineal determinista (sin `Math.random`, para que una corrida repita la anterior). Para las pruebas de PDF y las capturas.
 */

import type { AjusteCrudo, EntradaReporte, TicketDelDiaCrudo } from '../../src/modulos/reportes/armar';
import type { ReembolsoDelDiaDto } from '../../src/modulos/cierres/cierres.dto';
import { entradaF1 } from './reporte-f1';

const PILA = ['Clorinda', 'Teodosio', 'Eufrasia', 'Obdulia', 'Casimiro', 'Perpetua', 'Wenceslao', 'Domitila', 'Fulgencio', 'Leocadia', 'Ludovico', 'Hermenegildo', 'Escolástica'];
const APELLIDO = ['Peñaflor', 'Ventura', 'Montero', 'Carranco', 'Loredo', 'Anzaldúa', 'Ibarrola', 'Quintanar', 'Ochoterena', 'Villaseca', 'Barrientos'];
const SUFIJO = ['Ejemplo', 'Ficticio', 'Muestra', 'Demo'];
const METODOS = ['efectivo', 'tarjeta', 'transferencia', 'en_linea'] as const;
const MONTOS = [43_750, 43_750, 43_750, 262_500, 87_500, 525_000, 25_000, 87_500];

/** Congruencia lineal (Numerical Recipes): misma semilla, misma serie. */
function azar(semilla: number): () => number {
  let x = semilla >>> 0;
  return () => {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    return x / 2 ** 32;
  };
}

export const nombreFicticio = (i: number): string => `${PILA[i % PILA.length]} ${APELLIDO[(i * 7) % APELLIDO.length]} ${SUFIJO[i % SUFIJO.length]}`;

/** Un texto de exactamente 300 caracteres (el máximo del motivo de un ajuste) que termina en `Todo bien.` */
export const MOTIVO_300 =
  'La persona pidió pagar solo un mes y se capturó la anualidad completa. Se revisó con ella en la ventanilla, se devolvió el dinero en el momento y firmó de conformidad. El cobro correcto se hizo después, en otro ticket del mismo día, con la misma forma de pago y a nombre del mismo titular. Todo bien.';

const hhmm = (h: number, m: number) => `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;

/** `n` tickets del día entre `desdeHora` y `hastaHora`, más pagos en línea a otras horas (`extraLinea`: `[hora, minutos]`). */
export function ticketsSinteticos(n: number, folio0: number, desdeHora: number, hastaHora: number, extraLinea: [number, number][] = [], semilla = 7): TicketDelDiaCrudo[] {
  const r = azar(semilla);
  const lista: TicketDelDiaCrudo[] = [];
  const rangosPosibles: TicketDelDiaCrudo['rangos'][] = [
    [{ desde: '2027-01', hasta: '2027-01' }],
    [{ desde: '2027-01', hasta: '2027-06' }],
    [{ desde: '2026-12', hasta: '2026-12' }, { desde: '2026-12', hasta: '2027-01' }],
    [{ desde: '2027-01', hasta: '2027-12' }],
    [{ desde: '2026-10', hasta: '2026-10' }, { desde: '2026-12', hasta: '2026-12' }],
    [],
  ];
  for (let i = 0; i < n + extraLinea.length; i++) {
    const enLinea = i >= n;
    const [h, m] = enLinea ? extraLinea[i - n] : [desdeHora + Math.floor(r() * (hastaHora - desdeHora + 1)), Math.floor(r() * 60)];
    const rangos = rangosPosibles[Math.floor(r() * rangosPosibles.length)];
    const metodo: TicketDelDiaCrudo['metodo'] = enLinea ? 'en_linea' : METODOS[Math.floor(r() * 3)];
    const monto = MONTOS[Math.floor(r() * MONTOS.length)];
    lista.push({
      folio: 0,
      hora: hhmm(h, m),
      // Un titular se repite cada tanto: quien paga a las 9 y a las 17 cuenta en ambas horas.
      titularId: `titular-${i % Math.max(1, Math.floor(n * 0.8))}`,
      titularNombre: nombreFicticio(i % Math.max(1, Math.floor(n * 0.8))),
      rangos,
      conceptos: rangos.length === 0 ? [i % 2 ? 'porta_tag' : 'nuevo_tag'] : i % 9 === 0 ? ['nuevo_tag'] : [],
      metodo,
      totalCentavos: monto, ticketCentavos: monto, saldoAplicadoCentavos: 0, sustituyeFolio: null, anulado: false,
    });
  }
  lista.sort((a, b) => a.hora.localeCompare(b.hora));
  return lista.map((t, i) => ({ ...t, folio: folio0 + i }));
}

/** Agrupa tickets por método y suma a `ingresosPorDia` del día `fecha`. */
const aIngresos = (fecha: string, tickets: readonly TicketDelDiaCrudo[]) =>
  METODOS.flatMap((metodo) => {
    const de = tickets.filter((t) => t.metodo === metodo);
    return de.length === 0 ? [] : [{ fecha, metodo, centavos: de.reduce((s, t) => s + t.totalCentavos, 0), tickets: de.length }];
  });

const reembolsoEjemplo = (i: number): ReembolsoDelDiaDto => ({
  id: `r${i}`, tipo: 'suspension', en: '2026-12-31T20:10:00.000Z', hora: hhmm(14, 10 + i), concepto: `Suspensión del TAG 1000${i}`, titularNombre: nombreFicticio(30 + i),
  autorizoPor: { id: 's', nombre: 'super.norte' }, metodo: i % 2 ? 'transferencia' : 'efectivo', montoCentavos: 43_750 * (i + 1), ticketFolios: i === 0 ? [2385] : [2386, 2390], ticketFecha: null,
});

/** Día vacío: 1 de diciembre sin cobros, gastos ni cierre. */
export function entradaVacia(): EntradaReporte {
  return { ...entradaF1({ cerrado: false, fecha: '2026-12-01' }), fecha: '2026-12-01', hoy: '2026-12-01', ingresosPorDia: [], gastosPorDia: [], ticketsDelDia: [], gastosDelDia: [], ajustes: [], datosDesde: null, reembolsosDelDia: [] };
}

/** Día normal: el F1 (14 de diciembre), con meses y conceptos en algunos tickets, dos ajustes y un reembolso. */
export function entradaNormal(): EntradaReporte {
  const base = entradaF1();
  const rangos = [[{ desde: '2027-01', hasta: '2027-01' }], [{ desde: '2027-01', hasta: '2027-06' }], [{ desde: '2026-12', hasta: '2026-12' }, { desde: '2026-12', hasta: '2027-01' }], []];
  const tickets = base.ticketsDelDia.map((t, i) => ({ ...t, titularNombre: nombreFicticio(Number(t.titularId.split('-')[1])), rangos: rangos[i % rangos.length], conceptos: i % rangos.length === 3 ? (['nuevo_tag'] as const).slice() : i === 5 ? (['porta_tag'] as const).slice() : [] }));
  const ajustes: AjusteCrudo[] = [
    { tipo: 'ticket_anulado', folio: 1204, fechaOperacion: '2026-12-02', fechaAjuste: '2026-12-03', horaAjuste: '10:12', anteriorCentavos: 87_500, nuevoCentavos: 0, diferenciaCentavos: -87_500, motivo: 'Se cobró dos veces el mismo TAG; el pago bueno es el ticket 1203.', instante: '2026-12-03T16:12:00.000000' },
    { tipo: 'saldo_ajustado', folio: null, fechaOperacion: '2026-12-09', fechaAjuste: '2026-12-14', horaAjuste: '08:31', anteriorCentavos: 273_980, nuevoCentavos: 278_980, diferenciaCentavos: 5_000, motivo: 'Aparecieron $50.00 al recontar el fondo de caja.', instante: '2026-12-14T14:31:00.000000' },
  ];
  return { ...base, ticketsDelDia: tickets, ajustes, reembolsosDelDia: [reembolsoEjemplo(0)] };
}

/** Los 5 ajustes del día pesado: uno con el motivo de 300 caracteres y uno hecho el día del reporte. */
export function ajustesPesados(): AjusteCrudo[] {
  return [
    { tipo: 'ticket_anulado', folio: 2036, fechaOperacion: '2026-11-28', fechaAjuste: '2026-12-02', horaAjuste: '10:12', anteriorCentavos: 87_500, nuevoCentavos: 0, diferenciaCentavos: -87_500, motivo: 'Se cobró dos veces el mismo TAG; el pago bueno es el ticket 2035.', instante: '2026-12-02T16:12:00.000000' },
    { tipo: 'saldo_ajustado', folio: null, fechaOperacion: '2026-12-09', fechaAjuste: '2026-12-10', horaAjuste: '08:31', anteriorCentavos: 273_980, nuevoCentavos: 278_980, diferenciaCentavos: 5_000, motivo: 'Aparecieron $50.00 al recontar el fondo de caja.', instante: '2026-12-10T14:31:00.000000' },
    { tipo: 'ticket_anulado', folio: 2124, fechaOperacion: '2026-12-17', fechaAjuste: '2026-12-17', horaAjuste: '11:34', anteriorCentavos: 525_000, nuevoCentavos: 0, diferenciaCentavos: -525_000, motivo: MOTIVO_300, instante: '2026-12-17T17:34:00.000000' },
    { tipo: 'gasto_cancelado', folio: 62, fechaOperacion: '2026-12-17', fechaAjuste: '2026-12-17', horaAjuste: '12:48', anteriorCentavos: 64_550, nuevoCentavos: 0, diferenciaCentavos: -64_550, motivo: 'Se capturó con el monto de otra nota.', instante: '2026-12-17T18:48:00.000000' },
    { tipo: 'ticket_anulado', folio: 2377, fechaOperacion: '2026-12-30', fechaAjuste: '2026-12-31', horaAjuste: '08:22', anteriorCentavos: 43_750, nuevoCentavos: 0, diferenciaCentavos: -43_750, motivo: 'Forma de pago equivocada: era transferencia y se capturó efectivo.', instante: '2026-12-31T14:22:00.000000' },
  ];
}

/** Día pesado: 31 de diciembre, 200 tickets de las 8 a las 20 y pagos en línea de madrugada y de noche, 31 días de recaudación y gasto. */
export function entradaPesada(): EntradaReporte {
  const base = entradaF1({ fecha: '2026-12-31' });
  const tickets = ticketsSinteticos(200, 2380, 8, 20, [[3, 5], [3, 40], [22, 15]]);
  const r = azar(99);
  const ingresos = Array.from({ length: 30 }, (_, i) => {
    const fecha = `2026-12-${String(i + 1).padStart(2, '0')}`;
    return i % 6 === 5 ? [] : METODOS.flatMap((metodo, j) => (metodo === 'en_linea' && r() > 0.3 ? [] : [{ fecha, metodo, centavos: Math.round((3_000_000 + r() * 4_000_000) / 25) * 25, tickets: 3 + j }]));
  }).flat();
  // El gasto del 31 es el de `gastosDelDia` (la tabla del día y el gasto diario cuadran); los demás días, inventados.
  const gastos = Array.from({ length: 31 }, (_, i) => ({ fecha: `2026-12-${String(i + 1).padStart(2, '0')}`, centavos: i === 30 ? 345_550 : i % 3 === 2 ? 0 : Math.round((50_000 + r() * 250_000) / 50) * 50 })).filter((g) => g.centavos > 0);
  const ajustes = ajustesPesados();
  return {
    ...base,
    fecha: '2026-12-31',
    hoy: '2026-12-31',
    efectivoEnCaja: base.efectivoEnCaja && { ...base.efectivoEnCaja, cerradoEn: '2027-01-01T03:03:00.000Z' },
    ingresosPorDia: [...ingresos, ...aIngresos('2026-12-31', tickets)],
    gastosPorDia: gastos,
    ticketsDelDia: tickets,
    ajustes,
    gastosDelDia: [
      { folio: 88, hora: '09:15', concepto: 'Garrafones de agua para la caseta', autorizo: 'Administración', registradoPor: { id: 'c', nombre: 'caja.norte' }, estado: 'registrado', montoCentavos: 18_000 },
      { folio: 89, hora: '13:30', concepto: 'Reparación de la pluma de salida', autorizo: 'Administración', registradoPor: { id: 's', nombre: 'super.norte' }, estado: 'registrado', montoCentavos: 327_550 },
    ],
    reembolsosDelDia: [reembolsoEjemplo(0), reembolsoEjemplo(1)],
    metodosActivos: ['efectivo', 'tarjeta', 'transferencia'],
  };
}
