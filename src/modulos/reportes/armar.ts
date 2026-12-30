import type { Centavos } from '../../core/dinero';
import { esFecha, rangoMeses, type Fecha } from '../../core/meses';
import { METODOS, metodosDelCorte } from '../../core/metodos-pago';
import { METODOS_REEMBOLSO_REPORTE, type MetodoReembolsoReporte } from '../../core/reembolso';
import { unirPeriodos, type PeriodoMeses } from '../../core/periodos-meses';
import { formaDePago, gastoYtdPorMes, horasDeTickets, porcentajeDecimas, productividadPorHora, tablaConTotales } from '../../core/reporte-cierre';
import type { Metodo } from '../../core/tipos';
import type { PersonaDto } from '../solicitudes/solicitudes.dto';
import type { AnuladosSinAutorizacionDto, DineroRetenidoDto, ReembolsoDelDiaDto } from '../cierres/cierres.dto';
import type { AjusteReporteDto, EfectivoEnCajaDto, FormaDePagoPeriodoDto, GastoDelDiaDto, ReporteCierreDto, TablaResultadosDto, TicketDelDiaDto } from './reportes.dto';

/**
 * Arma el reporte de cierre (spec 012) a partir de los agregados de SQL. Puro: todo el redondeo sale de `core/reporte-cierre.ts`
 * (D-3), una sola vez. MTD y YTD son de calendario (D-4); las 3 tablas y los 3 pasteles llevan las mismas filas (`metodos`, D-10).
 */
/**
 * Spec 037 (R-3): un ticket del día (vigente, o anulado que conserva su cobro: spec 043) como lo lee `ticketsDelDia`. De esta MISMA lista salen «Ingresos del día», la tabla por hora y
 * los clientes atendidos (T-0 §4: así no pueden descuadrarse entre sí). `rangos` son los meses de cada renglón, sin unir.
 */
export interface TicketDelDiaCrudo {
  folio: number;
  /** Hora local, HH:mm. */
  hora: string;
  titularId: string;
  titularNombre: string;
  rangos: readonly PeriodoMeses[];
  conceptos: TicketDelDiaDto['conceptos'];
  metodo: Metodo;
  /** Lo que entró ese día (spec 043). */
  totalCentavos: Centavos;
  ticketCentavos: Centavos;
  saldoAplicadoCentavos: Centavos;
  sustituyeFolio: number | null;
  anulado: boolean;
}

/** Spec 037 (R-5): un ajuste con su instante (ISO 8601) para ordenar por fecha y hora del ajuste, incluso dentro del mismo minuto. */
export type AjusteCrudo = AjusteReporteDto & { instante: string };

export interface EntradaReporte {
  fecha: Fecha;
  hoy: Fecha;
  privada: PersonaDto;
  empresa: string;
  zonaHoraria: string;
  metodosActivos: readonly Metodo[];
  datosDesde: Fecha | null;
  /** Tickets vigentes por día local y método, del 1 de enero al día del reporte. */
  ingresosPorDia: readonly { fecha: Fecha; metodo: Metodo; centavos: Centavos; tickets: number }[];
  /** Gastos registrados (no cancelados) por día local, del 1 de enero al día del reporte. */
  gastosPorDia: readonly { fecha: Fecha; centavos: Centavos }[];
  /** Spec 037: los tickets vigentes del día. Alimentan Ingresos del día, la productividad por hora y los clientes atendidos. */
  ticketsDelDia: readonly TicketDelDiaCrudo[];
  /** Spec 037 (R-5): ajustes y cancelaciones del mes (1 del mes al día del reporte, hechos o de operaciones de ese rango). */
  ajustes: readonly AjusteCrudo[];
  gastosDelDia: readonly GastoDelDiaDto[];
  efectivoEnCaja: EfectivoEnCajaDto | null;
  /** Spec 019: reembolsos por día local y método (T-0 019: también `en_linea`), del 1 de enero al día del reporte (vacío o ausente si no hubo). */
  reembolsosPorDia?: readonly { fecha: Fecha; metodo: MetodoReembolsoReporte; centavos: Centavos }[];
  /** Spec 019: los reembolsos del día, para la sección "Reembolsos del día". */
  reembolsosDelDia?: readonly ReembolsoDelDiaDto[];
  /** Spec 043: el dinero de tickets anulados que se usó o se perdió ese día (ausente si no hubo). */
  dineroRetenido?: readonly DineroRetenidoDto[];
  /** Spec 052: «Anulados y cobrados de nuevo sin autorización» del día (ausente si no hubo). */
  anuladosSinAutorizacion?: AnuladosSinAutorizacionDto;
  /** Spec 025: el cargo por servicio en línea por día local, del 1 de enero al día del reporte (vacío o ausente si no hubo). */
  cargoServicioPorDia?: readonly { fecha: Fecha; centavos: Centavos }[];
  /** Spec 044: el IVA de los tickets con factura por día local, del 1 de enero al día del reporte (vacío o ausente si no hubo). */
  ivaPorDia?: readonly { fecha: Fecha; centavos: Centavos }[];
}

/** Orden fijo de los conceptos de un ticket en el contrato. */
const CONCEPTOS: TicketDelDiaDto['conceptos'] = ['nuevo_tag', 'porta_tag', 'reposicion'];

/** % en décimas, nulo si el total es 0 (se pinta "—"). */
const porcentaje = (parte: Centavos, total: Centavos): number | null => (total === 0 ? null : porcentajeDecimas(parte, total));

/** Lo que necesita la tabla de resultados y el pastel de un periodo, por día local. */
export type AgregadosPorDia = Pick<EntradaReporte, 'metodosActivos' | 'ingresosPorDia' | 'gastosPorDia' | 'reembolsosPorDia' | 'cargoServicioPorDia' | 'ivaPorDia'>;

/**
 * La tabla de resultados y la forma de pago de uno o más periodos que acaban en `hasta`; las comparten Día (DÍA, MTD y YTD) y los reportes de
 * Mes y Año (spec 054). Las filas (`metodos`, devoluciones, cargo e IVA) se deciden una vez, con todo el rango `desdeTodo`..`hasta`.
 */
export function resultadosPorPeriodo(e: AgregadosPorDia, desdeTodo: Fecha, hasta: Fecha): { metodos: Metodo[]; periodo: (desde: Fecha) => { tabla: TablaResultadosDto; pastel: FormaDePagoPeriodoDto } } {
  const enRango = (f: Fecha, desde: Fecha) => f >= desde && f <= hasta;

  const ingresos = (desde: Fecha): Record<Metodo, Centavos> => {
    const r: Record<Metodo, Centavos> = { efectivo: 0, tarjeta: 0, transferencia: 0, en_linea: 0 };
    for (const i of e.ingresosPorDia) if (enRango(i.fecha, desde)) r[i.metodo] += i.centavos;
    return r;
  };
  const gastos = (desde: Fecha): Centavos => e.gastosPorDia.reduce((s, g) => s + (enRango(g.fecha, desde) ? g.centavos : 0), 0);
  const porDiaReembolsos = e.reembolsosPorDia ?? [];
  const reembolsos = (desde: Fecha): Record<MetodoReembolsoReporte, Centavos> => {
    const r: Record<MetodoReembolsoReporte, Centavos> = { efectivo: 0, transferencia: 0, en_linea: 0 };
    for (const x of porDiaReembolsos) if (enRango(x.fecha, desde)) r[x.metodo] += x.centavos;
    return r;
  };
  // Spec 019: la fila "− Reembolsos" lleva los métodos con algún reembolso en el rango, los mismos en todos los periodos (T-0 019: y en línea).
  // Spec 025: el renglón informativo del cargo por servicio, en todos los periodos si hubo alguno en el rango.
  const porDiaCargo = e.cargoServicioPorDia ?? [];
  const conCargo = porDiaCargo.some((x) => enRango(x.fecha, desdeTodo) && x.centavos > 0);
  const cargo = (desde: Fecha): Centavos => porDiaCargo.reduce((s, x) => s + (enRango(x.fecha, desde) ? x.centavos : 0), 0);
  // Spec 044: el IVA de los tickets vigentes con factura: otro renglón informativo que no se suma, con la misma regla.
  const porDiaIva = e.ivaPorDia ?? [];
  const conIva = porDiaIva.some((x) => enRango(x.fecha, desdeTodo) && x.centavos > 0);
  const iva = (desde: Fecha): Centavos => porDiaIva.reduce((s, x) => s + (enRango(x.fecha, desde) ? x.centavos : 0), 0);
  const metodosReembolso = METODOS_REEMBOLSO_REPORTE.filter((m) => porDiaReembolsos.some((x) => x.metodo === m && enRango(x.fecha, desdeTodo) && x.centavos > 0));

  // API-5: métodos del corte en todo el rango (en Día, el YTD). Los gastos son en efectivo: si los hay, la fila Efectivo va aunque esté inactivo.
  const conMovimientos = METODOS.filter((m) => e.ingresosPorDia.some((i) => i.metodo === m && enRango(i.fecha, desdeTodo) && i.tickets > 0));
  const metodos = metodosDelCorte(e.metodosActivos, gastos(desdeTodo) > 0 ? [...conMovimientos, 'efectivo'] : conMovimientos);

  const periodo = (desde: Fecha): { tabla: TablaResultadosDto; pastel: FormaDePagoPeriodoDto } => {
    const ing = ingresos(desde);
    const g = gastos(desde);
    const base = tablaConTotales(metodos.map((m) => ({ etiqueta: m, valores: [ing[m], m === 'efectivo' ? -g : 0] })));
    let tabla: TablaResultadosDto = base;
    if (metodosReembolso.length > 0) {
      // Spec 019: el neto de cada método no cambia; el Total descuenta los reembolsos (efectivo, transferencia y, T-0 019, en línea).
      const r = reembolsos(desde);
      const total = 0 - metodosReembolso.reduce((s, m) => s + r[m], 0); // `0 −`: sin reembolsos da 0, no −0
      tabla = {
        filas: base.filas,
        reembolsos: { totalCentavos: total, porMetodo: metodosReembolso.map((m) => ({ metodo: m, centavos: 0 - r[m] })) },
        totalesColumna: base.totalesColumna,
        granTotal: base.granTotal + total,
      };
    }
    // Spec 025: informativo; no cambia `granTotal`.
    if (conCargo) tabla = { ...tabla, cargoServicio: { centavos: cargo(desde) } };
    if (conIva) tabla = { ...tabla, ivaIncluido: { centavos: iva(desde) } };
    const fp = formaDePago(Object.fromEntries(metodos.map((m) => [m, ing[m]])));
    return {
      tabla,
      pastel: {
        segmentos: fp.segmentos.filter((s) => metodos.includes(s.metodo)).map((s) => ({ ...s, porcentajeDecimas: fp.granTotalCentavos === 0 ? null : s.porcentajeDecimas })),
        granTotalCentavos: fp.granTotalCentavos,
      },
    };
  };
  return { metodos, periodo };
}

export function armarReporte(e: EntradaReporte): ReporteCierreDto {
  if (!esFecha(e.fecha)) throw new RangeError(`fecha inválida: ${e.fecha}`);
  const mes = e.fecha.slice(0, 7);
  const mtdDesde = `${mes}-01`;
  const ytdDesde = `${e.fecha.slice(0, 4)}-01-01`;
  const { metodos, periodo } = resultadosPorPeriodo(e, ytdDesde, e.fecha);
  const dia = periodo(e.fecha);
  const mtd = periodo(mtdDesde);
  const ytd = periodo(ytdDesde);

  // Spec 042: una entrega en $0 sale en Ingresos del día, pero no es un cobro: no cuenta en la productividad ni baja el ticket promedio.
  const delDia = horasDeTickets(e.ticketsDelDia.filter((t) => t.ticketCentavos > 0).map((t) => ({ hora: Number(t.hora.slice(0, 2)), titularId: t.titularId, metodo: t.metodo, totalCentavos: t.totalCentavos })));
  const prod = productividadPorHora(delDia.horas, delDia.clientesAtendidos);
  const ticketsOrdenados: TicketDelDiaDto[] = [...e.ticketsDelDia]
    .sort((a, b) => a.folio - b.folio)
    .map((t) => ({ folio: t.folio, hora: t.hora, titularNombre: t.titularNombre, periodos: unirPeriodos(t.rangos), conceptos: CONCEPTOS.filter((c) => t.conceptos.includes(c)), metodo: t.metodo, totalCentavos: t.totalCentavos,
      ticketCentavos: t.ticketCentavos, saldoAplicadoCentavos: t.saldoAplicadoCentavos, sustituyeFolio: t.sustituyeFolio, anulado: t.anulado }));
  const gastoPorFecha = new Map<Fecha, Centavos>();
  for (const g of e.gastosPorDia) gastoPorFecha.set(g.fecha, (gastoPorFecha.get(g.fecha) ?? 0) + g.centavos);
  const gastoDias = Array.from({ length: Number(e.fecha.slice(8, 10)) }, (_, i) => {
    const fecha = `${mes}-${String(i + 1).padStart(2, '0')}`;
    return { dia: i + 1, fecha, centavos: gastoPorFecha.get(fecha) ?? 0 };
  });
  const totalGastoMes = gastoDias.reduce((s, d) => s + d.centavos, 0);

  const diasDelMes = Number(e.fecha.slice(8, 10));
  const filasDias = Array.from({ length: diasDelMes }, (_, i) => {
    const fecha = `${mes}-${String(i + 1).padStart(2, '0')}`;
    const r: Record<Metodo, Centavos> = { efectivo: 0, tarjeta: 0, transferencia: 0, en_linea: 0 };
    for (const x of e.ingresosPorDia) if (x.fecha === fecha) r[x.metodo] += x.centavos;
    return {
      dia: i + 1, fecha, efectivoCentavos: r.efectivo, tarjetaCentavos: r.tarjeta, transferenciaCentavos: r.transferencia, enLineaCentavos: r.en_linea,
      totalCentavos: r.efectivo + r.tarjeta + r.transferencia + r.en_linea,
    };
  });
  const totalMes = filasDias.reduce((s, d) => s + d.totalCentavos, 0);

  const gastoMes = gastoYtdPorMes(
    e.fecha,
    rangoMeses(`${e.fecha.slice(0, 4)}-01`, Number(mes.slice(5, 7)))
      .map((m) => ({ mes: m, centavos: e.gastosPorDia.reduce((s, g) => s + (g.fecha.startsWith(m) && g.fecha <= e.fecha ? g.centavos : 0), 0) }))
      .filter((m) => m.centavos > 0),
  );
  const mesDatos = e.datosDesde?.slice(0, 7) ?? null;

  return {
    fecha: e.fecha,
    hoy: e.hoy,
    privada: e.privada,
    empresa: e.empresa,
    zonaHoraria: e.zonaHoraria,
    estado: e.efectivoEnCaja ? 'cerrado' : 'abierto',
    mtdDesde,
    ytdDesde,
    datosDesde: e.datosDesde,
    metodos,
    resultados: { dia: dia.tabla, mtd: mtd.tabla, ytd: ytd.tabla },
    formaDePago: { dia: dia.pastel, mtd: mtd.pastel, ytd: ytd.pastel },
    efectivoEnCaja: e.efectivoEnCaja,
    productividad: {
      clientesAtendidos: prod.clientesAtendidos,
      tickets: prod.totalTickets,
      totalCentavos: prod.totalCentavos,
      horasConActividad: prod.horasConActividad,
      ticketsEnCaja: prod.ticketsEnCaja,
      horasDeReloj: prod.horasDeReloj,
      primeraHora: prod.primeraHora,
      ultimaHora: prod.ultimaHora,
      ticketsPorHoraDecimas: prod.ticketsPorHoraDecimas,
      ticketPromedioCentavos: prod.ticketPromedioCentavos,
      horas: prod.horas,
    },
    recaudacionDiaria: {
      dias: filasDias.map((d) => ({ ...d, porcentajeDecimas: porcentaje(d.totalCentavos, totalMes) })),
      total: {
        efectivoCentavos: filasDias.reduce((s, d) => s + d.efectivoCentavos, 0),
        tarjetaCentavos: filasDias.reduce((s, d) => s + d.tarjetaCentavos, 0),
        transferenciaCentavos: filasDias.reduce((s, d) => s + d.transferenciaCentavos, 0),
        enLineaCentavos: filasDias.reduce((s, d) => s + d.enLineaCentavos, 0),
        totalCentavos: totalMes,
      },
    },
    gastosYtdPorMes: {
      meses: gastoMes.meses.map((m) =>
        mesDatos === null || m.mes < mesDatos
          ? { mes: m.mes, centavos: null, porcentajeDecimas: null }
          : { mes: m.mes, centavos: m.centavos, porcentajeDecimas: gastoMes.totalCentavos === 0 ? null : m.porcentajeDecimas },
      ),
      totalCentavos: gastoMes.totalCentavos,
    },
    gastosDelDia: {
      items: [...e.gastosDelDia].sort((a, b) => a.folio - b.folio),
      totalCentavos: e.gastosDelDia.reduce((s, g) => s + (g.estado === 'registrado' ? g.montoCentavos : 0), 0),
    },
    reembolsosDelDia: [...(e.reembolsosDelDia ?? [])],
    dineroRetenido: [...(e.dineroRetenido ?? [])],
    anuladosSinAutorizacion: e.anuladosSinAutorizacion ?? { filas: [], porUsuario: [], total: { veces: 0, devueltoCentavos: 0, cobradoCentavos: 0 } },
    ingresosDelDia: { tickets: ticketsOrdenados, totalCentavos: ticketsOrdenados.reduce((s, t) => s + t.totalCentavos, 0) },
    gastoDiario: { dias: gastoDias.map((d) => ({ ...d, porcentajeDecimas: porcentaje(d.centavos, totalGastoMes) })), totalCentavos: totalGastoMes },
    ajustes: [...e.ajustes]
      .sort((a, b) => (a.instante < b.instante ? -1 : a.instante > b.instante ? 1 : a.tipo.localeCompare(b.tipo) || (a.folio ?? 0) - (b.folio ?? 0)))
      .map((a) => ({
        tipo: a.tipo, folio: a.folio, fechaOperacion: a.fechaOperacion, fechaAjuste: a.fechaAjuste, horaAjuste: a.horaAjuste,
        anteriorCentavos: a.anteriorCentavos, nuevoCentavos: a.nuevoCentavos, diferenciaCentavos: a.diferenciaCentavos, motivo: a.motivo,
      })),
  };
}
