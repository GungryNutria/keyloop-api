import type { Centavos } from '../../core/dinero';
import { esFecha, rangoMeses, type Fecha } from '../../core/meses';
import { METODOS, metodosDelCorte } from '../../core/metodos-pago';
import { formaDePago, gastoYtdPorMes, porcentajeDecimas, productividadPorHora, tablaConTotales } from '../../core/reporte-cierre';
import type { Metodo } from '../../core/tipos';
import type { PersonaDto } from '../solicitudes/solicitudes.dto';
import type { EfectivoEnCajaDto, FormaDePagoPeriodoDto, GastoDelDiaDto, ReporteCierreDto, TablaResultadosDto } from './reportes.dto';

/**
 * Arma el reporte de cierre (spec 012) a partir de los agregados de SQL. Puro: todo el redondeo sale de `core/reporte-cierre.ts`
 * (D-3), una sola vez. MTD y YTD son de calendario (D-4); las 3 tablas y los 3 pasteles llevan las mismas filas (`metodos`, D-10).
 */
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
  /** Tickets vigentes del día por hora local. */
  horas: readonly { hora: number; tickets: number; totalCentavos: Centavos }[];
  clientesAtendidos: number;
  gastosDelDia: readonly GastoDelDiaDto[];
  efectivoEnCaja: EfectivoEnCajaDto | null;
}

/** % en décimas, nulo si el total es 0 (se pinta "—"). */
const porcentaje = (parte: Centavos, total: Centavos): number | null => (total === 0 ? null : porcentajeDecimas(parte, total));

export function armarReporte(e: EntradaReporte): ReporteCierreDto {
  if (!esFecha(e.fecha)) throw new RangeError(`fecha inválida: ${e.fecha}`);
  const mes = e.fecha.slice(0, 7);
  const mtdDesde = `${mes}-01`;
  const ytdDesde = `${e.fecha.slice(0, 4)}-01-01`;
  const enRango = (f: Fecha, desde: Fecha) => f >= desde && f <= e.fecha;

  const ingresos = (desde: Fecha): Record<Metodo, Centavos> => {
    const r: Record<Metodo, Centavos> = { efectivo: 0, tarjeta: 0, transferencia: 0 };
    for (const i of e.ingresosPorDia) if (enRango(i.fecha, desde)) r[i.metodo] += i.centavos;
    return r;
  };
  const gastos = (desde: Fecha): Centavos => e.gastosPorDia.reduce((s, g) => s + (enRango(g.fecha, desde) ? g.centavos : 0), 0);

  // API-5: métodos del corte en el rango YTD. Los gastos son en efectivo: si los hay, la fila Efectivo va aunque esté inactivo.
  const conMovimientos = METODOS.filter((m) => e.ingresosPorDia.some((i) => i.metodo === m && enRango(i.fecha, ytdDesde) && i.tickets > 0));
  const metodos = metodosDelCorte(e.metodosActivos, gastos(ytdDesde) > 0 ? [...conMovimientos, 'efectivo'] : conMovimientos);

  const periodo = (desde: Fecha): { tabla: TablaResultadosDto; pastel: FormaDePagoPeriodoDto } => {
    const ing = ingresos(desde);
    const g = gastos(desde);
    const tabla = tablaConTotales(metodos.map((m) => ({ etiqueta: m, valores: [ing[m], m === 'efectivo' ? -g : 0] })));
    const fp = formaDePago(Object.fromEntries(metodos.map((m) => [m, ing[m]])));
    return {
      tabla,
      pastel: {
        segmentos: fp.segmentos.filter((s) => metodos.includes(s.metodo)).map((s) => ({ ...s, porcentajeDecimas: fp.granTotalCentavos === 0 ? null : s.porcentajeDecimas })),
        granTotalCentavos: fp.granTotalCentavos,
      },
    };
  };
  const dia = periodo(e.fecha);
  const mtd = periodo(mtdDesde);
  const ytd = periodo(ytdDesde);

  const prod = productividadPorHora(e.horas, e.clientesAtendidos);

  const diasDelMes = Number(e.fecha.slice(8, 10));
  const filasDias = Array.from({ length: diasDelMes }, (_, i) => {
    const fecha = `${mes}-${String(i + 1).padStart(2, '0')}`;
    const r: Record<Metodo, Centavos> = { efectivo: 0, tarjeta: 0, transferencia: 0 };
    for (const x of e.ingresosPorDia) if (x.fecha === fecha) r[x.metodo] += x.centavos;
    return { dia: i + 1, fecha, efectivoCentavos: r.efectivo, tarjetaCentavos: r.tarjeta, transferenciaCentavos: r.transferencia, totalCentavos: r.efectivo + r.tarjeta + r.transferencia };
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
  };
}
