import type { Metodo } from '../../../core/tipos';
import type { FormaDePagoPeriodoDto, ReporteCierreDto, TablaResultadosDto } from '../reportes.dto';

/**
 * El reporte de cierre ya formateado para el PDF (spec 012, R-7, D-3): solo textos y las cifras que dibujan las gráficas. El redondeo
 * viene hecho de la API; aquí solo se formatea, con el mismo criterio que la web (`$1,234.56`, `-$840.00`, `44.9 %`, `—`).
 */

const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const MESES_LARGOS = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
const DIAS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
export const ETIQUETA_METODO: Record<Metodo, string> = { efectivo: 'Efectivo', tarjeta: 'Tarjeta', transferencia: 'Transferencia', en_linea: 'En línea' };
export const RAYA = '—';
/**
 * Spec 037 (sustituye D-11): el texto dice lo que calcula el número. Numerador = tickets cobrados en caja (los pagos en línea no
 * entran); denominador = horas de reloj de la primera a la última con cobros en caja, aunque alguna esté vacía.
 */
export const NOTA_PRODUCTIVIDAD =
  'Tickets por hora = tickets cobrados en caja ÷ horas de reloj de la primera a la última con cobros en caja, aunque alguna esté vacía; los pagos en línea no cuentan. Cliente atendido = titular distinto con un ticket vigente.';
export const NOTA_REDONDEO = 'Los porcentajes se redondean por separado; su suma puede dar 99.9 % o 100.1 %.';

/** `$1,234.56`; negativo `-$840.00` (signo de `formatoMoneda`, H-8: el dinero conserva centavos). */
export function dinero(centavos: number): string {
  const abs = Math.abs(centavos);
  const enteros = Math.floor(abs / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${centavos < 0 ? '-' : ''}$${enteros}.${String(abs % 100).padStart(2, '0')}`;
}

/** Dinero con signo explícito (`+$45.50`, `-$600.00`, `$0.00`). */
export const dineroConSigno = (centavos: number): string => (centavos > 0 ? `+${dinero(centavos)}` : dinero(centavos));

/** Décimas a texto con un decimal (`24` → `2.4`, `-5` → `-0.5`). */
export const decimal = (decimas: number): string => `${decimas < 0 ? '-' : ''}${Math.floor(Math.abs(decimas) / 10)}.${Math.abs(decimas) % 10}`;

/** `44.9 %`; nulo (total 0 o sin datos) → `—`. */
export const porcentaje = (decimas: number | null): string => (decimas === null ? RAYA : `${decimal(decimas)} %`);

const partes = (f: string) => ({ a: Number(f.slice(0, 4)), m: Number(f.slice(5, 7)), d: Number(f.slice(8, 10)) });
const diaSemana = (f: string): number => new Date(`${f}T00:00:00Z`).getUTCDay();
/** `14 dic 2026` */
export const fechaCorta = (f: string): string => `${partes(f).d} ${MESES[partes(f).m - 1]} ${partes(f).a}`;
/** `lun 14 dic 2026` */
export const fechaConDia = (f: string): string => `${DIAS[diaSemana(f)].slice(0, 3)} ${fechaCorta(f)}`;
/** `lunes 14 de diciembre de 2026` */
export const fechaLarga = (f: string): string => `${DIAS[diaSemana(f)]} ${partes(f).d} de ${MESES_LARGOS[partes(f).m - 1].toLowerCase()} de ${partes(f).a}`;
/** `dic 2026` */
export const mesCorto = (mes: string): string => `${MESES[Number(mes.slice(5, 7)) - 1]} ${mes.slice(0, 4)}`;

/** Fecha y hora locales de un instante (`14 dic 2026, 21:03`). */
function fechaHoraLocal(iso: string, tz: string): string {
  const d = new Date(iso);
  const fecha = d.toLocaleDateString('en-CA', { timeZone: tz });
  const hora = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);
  return `${fechaCorta(fecha)}, ${hora}`;
}

export interface SegmentoImprimible {
  metodo: Metodo;
  etiqueta: string;
  centavos: number;
  monto: string;
  porcentaje: string;
}

export interface PastelImprimible {
  etiqueta: string;
  granTotal: string;
  totalCentavos: number;
  segmentos: SegmentoImprimible[];
  totalPorcentaje: string;
}

export interface BarraImprimible {
  etiqueta: string;
  /** Nulo si el mes no tiene datos ("Sin datos"). */
  centavos: number | null;
  porcentaje: string;
}

export interface GastoImprimible {
  celdas: [folio: string, hora: string, concepto: string, autorizo: string, registro: string, estado: string, monto: string];
  cancelado: boolean;
}

export interface ReporteImprimible {
  info: { titulo: string };
  encabezado: { titulo: string; subtitulo: string; estado: string; periodos: string };
  pie: string;
  resultados: {
    grupos: { nombre: string; periodo: string }[];
    filas: { metodo: string; celdas: string[] }[];
    /** Spec 019: la fila "− Reembolsos" (solo en Neto) y su desglose por método; nula si en el año no hubo reembolsos. */
    reembolsos: { celdas: string[]; metodos: { metodo: string; celdas: string[] }[] } | null;
    total: string[];
    /** Spec 025: el renglón informativo del cargo por servicio en línea (solo Neto), después del Total; nulo si en el año no hubo. */
    cargoServicio: string[] | null;
  };
  pagos: PastelImprimible[];
  caja: { titulo: string; filas: { etiqueta: string; valor: string; total?: boolean }[] | null; sinCerrar: string | null };
  productividad: { encabezados: string[]; valores: string[]; nota: string };
  /** `encabezados` lleva la columna En línea solo si `metodos` la trae (spec 020 F2): sin pagos en línea, la tabla de siempre. */
  recaudacion: { titulo: string; encabezados: string[]; filas: string[][]; resaltada: number; total: string[] };
  gastosYtd: { titulo: string; filas: { mes: string; gasto: string; porcentaje: string; sinDatos: boolean }[]; total: string[]; barras: BarraImprimible[] };
  gastosDia: { filas: GastoImprimible[]; total: string };
}

export interface MetaImpresion {
  /** Fecha (AAAA-MM-DD) y hora (HH:mm) locales en que se generó el PDF. */
  generadoEl: { fecha: string; hora: string };
  generadoPor: string;
}

function celdasResultado(t: TablaResultadosDto, metodo: Metodo | null): string[] {
  if (metodo === null) {
    const [ing, gas] = t.totalesColumna;
    return [dinero(ing ?? 0), dinero(gas ?? 0), dinero(t.granTotal)];
  }
  const f = t.filas.find((x) => x.etiqueta === metodo);
  const [ing, gas] = f?.valores ?? [0, 0];
  // Todo gasto es en efectivo (UX-D9): en tarjeta y transferencia la columna Gastos no aplica.
  return [dinero(ing), metodo === 'efectivo' ? dinero(gas) : RAYA, dinero(f?.total ?? 0)];
}

/** Spec 019: la fila "− Reembolsos" de los 3 periodos: rayas en Ingresos y Gastos, el monto en Neto. */
function filaReembolsos(tablas: readonly TablaResultadosDto[]): ReporteImprimible['resultados']['reembolsos'] {
  const primera = tablas[0]?.reembolsos;
  if (!primera) return null;
  const neto = (centavos: number) => [RAYA, RAYA, dinero(centavos)];
  return {
    celdas: tablas.flatMap((t) => neto(t.reembolsos?.totalCentavos ?? 0)),
    metodos: primera.porMetodo.map(({ metodo }) => ({
      metodo: ETIQUETA_METODO[metodo],
      celdas: tablas.flatMap((t) => ['', '', dinero(t.reembolsos?.porMetodo.find((x) => x.metodo === metodo)?.centavos ?? 0)]),
    })),
  };
}

function pastel(etiqueta: string, p: FormaDePagoPeriodoDto): PastelImprimible {
  return {
    etiqueta,
    granTotal: dinero(p.granTotalCentavos),
    totalCentavos: p.granTotalCentavos,
    segmentos: p.segmentos.map((s) => ({ metodo: s.metodo, etiqueta: ETIQUETA_METODO[s.metodo], centavos: s.centavos, monto: dinero(s.centavos), porcentaje: porcentaje(s.porcentajeDecimas) })),
    // La fila Total dice siempre 100.0 % (UX-D16), aunque los % redondeados de sus filas sumen 99.9 o 100.1.
    totalPorcentaje: p.granTotalCentavos === 0 ? RAYA : '100.0 %',
  };
}

export function reporteImprimible(r: ReporteCierreDto, meta: MetaImpresion): ReporteImprimible {
  const mes = r.fecha.slice(0, 7);
  const anio = r.fecha.slice(0, 4);
  const caja = r.efectivoEnCaja;
  const diferencia = caja ? (caja.diferenciaCentavos === 0 ? 'Cuadra' : caja.diferenciaCentavos < 0 ? `Faltan ${dinero(-caja.diferenciaCentavos)}` : `Sobran ${dinero(caja.diferenciaCentavos)}`) : '';
  const periodos = [
    `MTD 1–${fechaCorta(r.fecha)}`,
    `YTD 1 ene–${fechaCorta(r.fecha)}`,
    ...(r.datosDesde && r.datosDesde > r.ytdDesde ? [`datos desde ${fechaCorta(r.datosDesde)}`] : []),
  ].join(' · ');
  const totalMes = r.recaudacionDiaria.total;
  const conEnLinea = r.metodos.includes('en_linea');
  const enLinea = (centavos: number): string[] => (conEnLinea ? [dinero(centavos)] : []);

  return {
    info: { titulo: `Reporte de cierre ${r.privada.nombre} ${r.fecha}` },
    encabezado: {
      titulo: 'Reporte de cierre de caja',
      subtitulo: `${r.empresa} · ${r.privada.nombre} · ${fechaLarga(r.fecha)}`,
      estado: caja ? `Día cerrado por ${caja.cerradoPor.nombre} · ${fechaHoraLocal(caja.cerradoEn, r.zonaHoraria)}` : 'Día sin cerrar',
      periodos,
    },
    pie: `Reporte de cierre · ${r.privada.nombre} · ${fechaConDia(r.fecha)} · Generado el ${fechaCorta(meta.generadoEl.fecha)}, ${meta.generadoEl.hora} por ${meta.generadoPor}`,
    resultados: {
      grupos: [
        { nombre: 'DÍA', periodo: fechaCorta(r.fecha) },
        { nombre: 'MTD', periodo: mesCorto(mes) },
        { nombre: 'YTD', periodo: anio },
      ],
      filas: r.metodos.map((m) => ({ metodo: ETIQUETA_METODO[m], celdas: [r.resultados.dia, r.resultados.mtd, r.resultados.ytd].flatMap((t) => celdasResultado(t, m)) })),
      reembolsos: filaReembolsos([r.resultados.dia, r.resultados.mtd, r.resultados.ytd]),
      total: [r.resultados.dia, r.resultados.mtd, r.resultados.ytd].flatMap((t) => celdasResultado(t, null)),
      cargoServicio: r.resultados.dia.cargoServicio
        ? [r.resultados.dia, r.resultados.mtd, r.resultados.ytd].flatMap((t) => [RAYA, RAYA, dinero(t.cargoServicio?.centavos ?? 0)])
        : null,
    },
    pagos: [
      pastel(`DÍA · ${fechaCorta(r.fecha)}`, r.formaDePago.dia),
      pastel(`MTD · ${mesCorto(mes)}`, r.formaDePago.mtd),
      pastel(`YTD · ${anio}`, r.formaDePago.ytd),
    ],
    caja: caja
      ? {
          titulo: `Efectivo en caja · al cierre, ${caja.horaCierre}`,
          filas: [
            { etiqueta: 'Saldo inicial', valor: dinero(caja.saldoInicialCentavos) },
            { etiqueta: '+ Efectivo cobrado', valor: dinero(caja.efectivoCobradoCentavos) },
            { etiqueta: '– Gastos en efectivo', valor: dinero(caja.gastosEfectivoCentavos) },
            ...(caja.reembolsosEfectivoCentavos ? [{ etiqueta: '– Reembolsos en efectivo', valor: dinero(caja.reembolsosEfectivoCentavos) }] : []),
            { etiqueta: '– Retiro al banco', valor: dinero(caja.retiroBancoCentavos) },
            ...(caja.ajusteSaldoCentavos !== 0 ? [{ etiqueta: '± Ajuste de saldo', valor: dineroConSigno(caja.ajusteSaldoCentavos) }] : []),
            { etiqueta: 'Saldo a continuar', valor: dinero(caja.saldoAContinuarCentavos), total: true },
            { etiqueta: 'Contado · diferencia', valor: `${dinero(caja.contadoCentavos)} · ${diferencia}` },
            ...(caja.movimientosPosteriores > 0 ? [{ etiqueta: `Movimientos posteriores (${caja.movimientosPosteriores})`, valor: dineroConSigno(caja.efectoPosteriorCentavos) }] : []),
          ],
          sinCerrar: null,
        }
      : { titulo: 'Efectivo en caja', filas: null, sinCerrar: 'Día sin cerrar: el efectivo en caja aparece cuando se cierre el día.' },
    productividad: {
      encabezados: ['Clientes atendidos', 'Tickets', 'Horas, de la primera a la última', 'Tickets por hora', 'Ticket promedio'],
      valores: [
        String(r.productividad.clientesAtendidos),
        String(r.productividad.tickets),
        String(r.productividad.horasDeReloj),
        decimal(r.productividad.ticketsPorHoraDecimas),
        dinero(r.productividad.ticketPromedioCentavos),
      ],
      nota: NOTA_PRODUCTIVIDAD,
    },
    recaudacion: {
      titulo: `Recaudación diaria MTD · ${mesCorto(mes)}`,
      encabezados: ['DÍA', 'Efectivo', 'Tarjeta', 'Transferencia', ...(conEnLinea ? [ETIQUETA_METODO.en_linea] : []), 'Total del día', '% del mes'],
      filas: r.recaudacionDiaria.dias.map((d) => [
        String(d.dia), dinero(d.efectivoCentavos), dinero(d.tarjetaCentavos), dinero(d.transferenciaCentavos), ...enLinea(d.enLineaCentavos), dinero(d.totalCentavos), porcentaje(d.porcentajeDecimas),
      ]),
      resaltada: r.recaudacionDiaria.dias.length - 1,
      total: [
        'Total MTD', dinero(totalMes.efectivoCentavos), dinero(totalMes.tarjetaCentavos), dinero(totalMes.transferenciaCentavos), ...enLinea(totalMes.enLineaCentavos),
        dinero(totalMes.totalCentavos), totalMes.totalCentavos === 0 ? RAYA : '100.0 %',
      ],
    },
    gastosYtd: {
      titulo: `Gastos YTD por mes · ${anio}`,
      filas: r.gastosYtdPorMes.meses.map((m) => ({
        mes: MESES_LARGOS[Number(m.mes.slice(5, 7)) - 1],
        gasto: m.centavos === null ? 'Sin datos' : dinero(m.centavos),
        porcentaje: porcentaje(m.porcentajeDecimas),
        sinDatos: m.centavos === null,
      })),
      total: ['Total YTD', dinero(r.gastosYtdPorMes.totalCentavos), r.gastosYtdPorMes.totalCentavos === 0 ? RAYA : '100.0 %'],
      barras: r.gastosYtdPorMes.meses.map((m) => ({ etiqueta: MESES[Number(m.mes.slice(5, 7)) - 1], centavos: m.centavos, porcentaje: porcentaje(m.porcentajeDecimas) })),
    },
    gastosDia: {
      filas: r.gastosDelDia.items.map((g) => ({
        celdas: [String(g.folio), g.hora, g.concepto, g.autorizo || RAYA, g.registradoPor.nombre, g.estado === 'cancelado' ? 'Cancelado' : 'Registrado', dinero(g.montoCentavos)],
        cancelado: g.estado === 'cancelado',
      })),
      total: dinero(r.gastosDelDia.totalCentavos),
    },
  };
}
