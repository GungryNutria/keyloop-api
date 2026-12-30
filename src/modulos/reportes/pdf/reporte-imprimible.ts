import type { Metodo } from '../../../core/tipos';
import { rangoMeses } from '../../cobro/pdf/ticket-imprimible';
import type { AjusteReporteDto, FormaDePagoPeriodoDto, ReporteCierreDto, TablaResultadosDto, TicketDelDiaDto } from '../reportes.dto';

/**
 * El reporte de cierre ya formateado para el PDF (spec 012, R-7, D-3): solo textos y las cifras que dibujan las gráficas. El redondeo
 * viene hecho de la API; aquí solo se formatea, con el mismo criterio que la web (`$1,234.56`, `-$840.00`, `44.9 %`, `—`).
 */

const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
export const MESES_LARGOS = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
const DIAS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
export const ETIQUETA_METODO: Record<Metodo, string> = { efectivo: 'Efectivo', tarjeta: 'Tarjeta', transferencia: 'Transferencia', en_linea: 'En línea' };
export const RAYA = '—';
/**
 * Spec 037 (sustituye D-11): el texto dice lo que calcula el número. Numerador = tickets cobrados en caja (los pagos en línea no
 * entran); denominador = horas de reloj de la primera a la última con cobros en caja, aunque alguna esté vacía.
 */
const NOTA_CLIENTE = 'Cliente atendido = titular distinto con un ticket vigente.';
/**
 * Mismo texto que la pantalla (`notaDeProductividad` de la web). Si hubo pagos en línea dice cuántos tickets son de cada tipo, porque la
 * columna Tickets los trae juntos y la división no saldría.
 */
export function notaProductividad(tickets: number, ticketsEnCaja: number): string {
  const enLinea = tickets - ticketsEnCaja;
  const reparto = enLinea > 0 ? ` Ese día hubo ${ticketsEnCaja} ${ticketsEnCaja === 1 ? 'ticket' : 'tickets'} en caja y ${enLinea} en línea.` : '';
  return `Tickets por hora = tickets cobrados en caja ÷ horas de reloj de la primera a la última con cobros en caja, aunque alguna esté vacía; los pagos en línea no cuentan.${reparto} ${NOTA_CLIENTE}`;
}
export const NOTA_HORAS =
  'Van todas las horas de la primera a la última con cobros en caja, aunque alguna esté vacía, y la hora de un pago en línea fuera de ese horario. La columna Clientes no se suma: quien pagó en dos horas cuenta en cada una, y en el total una sola vez.';
export const NOTA_GRAFICA_RECAUDACION = 'Arriba de cada columna, el total del día; abajo, su % del total del mes. Los montos por forma de pago están en la tabla siguiente.';
export const NOTA_GRAFICA_GASTO = 'Porcentaje de cada día sobre el gasto del mes. Los montos están en la tabla.';
export const NOTA_GASTO_DIARIO = 'No incluye los gastos cancelados.';
export const NOTA_INGRESOS = 'Cada ticket cuenta lo que entró ese día. Lo que venía de un ticket anulado no se suma otra vez.';
/** Misma frase que la pantalla: el cargo por servicio en línea no está en el total del día. */
export const NOTA_IVA = 'IVA de los tickets vigentes con factura; puede no coincidir con lo que entró ese día.';
export const notaCargoServicio = (monto: string): string => `Aparte se cobraron ${monto} de cargo por servicio en línea; no es ingreso de la privada.`;
export const NOTA_REEMBOLSOS = 'Solo el efectivo resta del esperado en caja. La devolución a la tarjeta no sale aquí.';
export const NOTA_AJUSTES = 'Salen los ajustes hechos en el mes y los de operaciones del mes, hasta el día del reporte. Las devoluciones van en Devoluciones del día.';
export const NOTA_RETENIDO = 'No se suma aquí. Este dinero ya se contó en el corte del día en que se cobró el ticket.';
export const NOTA_SIN_AUTORIZACION = 'No se suma aquí. Lo devuelto ya está en Devoluciones del día y lo cobrado en los ingresos. Diferencia: + se cobró lo que faltaba, − se devolvió lo que sobraba.';
export const SIN_TICKETS = 'Sin tickets este día.';
export const SIN_COBROS_MES = 'Sin cobros en el mes.';
export const SIN_GASTOS_MES = 'Sin gastos en el mes.';
export const SIN_AJUSTES = 'Sin ajustes ni cancelaciones en el mes.';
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

/** Una columna de la gráfica por día (R-1 y R-4): segmentos de abajo hacia arriba; `rotulo` va girado sobre la columna y `pie` bajo el día. */
export interface DiaGrafica {
  dia: number;
  centavos: number;
  rotulo: string;
  pie: string;
  segmentos: { metodo: Metodo | 'gasto'; centavos: number }[];
}

export interface GraficaDiaria {
  dias: DiaGrafica[];
  /** Días del mes del reporte: el eje lleva todos; los posteriores al día del reporte salen apagados y sin cifra. */
  diasDelMes: number;
  /** Día del reporte (se resalta). */
  hoy: number;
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
    /** Spec 044: «IVA incluido»; nulo si no hubo. */
    ivaIncluido: string[] | null;
  };
  pagos: PastelImprimible[];
  caja: { titulo: string; filas: { etiqueta: string; valor: string; total?: boolean }[] | null; sinCerrar: string | null; /** Spec 057: qué cambió por una corrección, bajo la tabla. */ avisos: string[] };
  productividad: { encabezados: string[]; valores: string[]; nota: string };
  /** Spec 037 (R-2): productividad hora por hora; sin filas si no hubo tickets. `vacia` marca las horas sin tickets (en gris). */
  horas: { filas: { celdas: [hora: string, clientes: string, tickets: string, cobrado: string]; vacia: boolean }[]; total: string[]; nota: string };
  /** `encabezados` lleva la columna En línea solo si `metodos` la trae (spec 020 F2): sin pagos en línea, la tabla de siempre. */
  recaudacion: {
    titulo: string;
    encabezados: string[];
    filas: string[][];
    resaltada: number;
    total: string[];
    /** Spec 037 (R-1): la gráfica apilada por forma de pago; nula si el mes va sin cobros. Va ANTES de la tabla. */
    tituloGrafica: string;
    grafica: { metodos: { metodo: Metodo; etiqueta: string }[]; datos: GraficaDiaria } | null;
  };
  /** Spec 037 (R-4): tabla y gráfica del gasto de cada día; sin gráfica ni tabla (solo el título y una línea) si el mes va sin gastos. */
  gastoDiario: { titulo: string; filas: string[][]; resaltada: number; total: string[]; grafica: GraficaDiaria | null };
  gastosYtd: { titulo: string; filas: { mes: string; gasto: string; porcentaje: string; sinDatos: boolean }[]; total: string[]; barras: BarraImprimible[] };
  gastosDia: { filas: GastoImprimible[]; total: string };
  /** Spec 037 (R-3): ingresos del día por folio. */
  ingresos: { filas: string[][]; total: string[]; nota: string };
  /** Spec 037 (R-6): reembolsos del día; sin filas el bloque no sale. */
  reembolsos: string[][];
  /** Spec 043: dinero que se quedó de tickets anulados; sin filas el bloque no sale. */
  retenido: string[][];
  /** Spec 052: anulados y cobrados de nuevo sin autorización y, aparte, por usuario (veces, devuelto, cobrado) con su Total; sin filas no sale. */
  sinAutorizacion: { filas: string[][]; totales: string[][] };
  /** Spec 037 (R-5): ajustes y cancelaciones del mes. */
  ajustes: { titulo: string; filas: string[][] };
}

const CONCEPTO: Record<TicketDelDiaDto['conceptos'][number], string> = { nuevo_tag: 'TAG nuevo', porta_tag: 'Porta TAG', reposicion: 'Reposición' };

/**
 * Columna «Meses» de Ingresos del día: los tramos (`dic 2026`, `oct a dic 2026`, `dic 2026 a mar 2027`) separados por coma y, si el ticket
 * además trae TAG nuevo, porta TAG o reposición, ambos: `dic 2026 · TAG nuevo`. Solo concepto: `TAG nuevo`. Nada de eso: `—`.
 */
export function textoMeses(t: Pick<TicketDelDiaDto, 'periodos' | 'conceptos'>): string {
  const partes = [t.periodos.map((p) => rangoMeses(p.desde, p.hasta)).join(', '), ...t.conceptos.map((c) => CONCEPTO[c])].filter((x) => x !== '');
  return partes.length === 0 ? RAYA : partes.join(' · ');
}

/** Spec 043: lo que explica el importe de un ticket: «· Anulado» y «· de $600.00; $500.00 venían del ticket 120». */
export function notaDeTicket(t: Pick<TicketDelDiaDto, 'anulado' | 'saldoAplicadoCentavos' | 'ticketCentavos' | 'sustituyeFolio'>): string {
  return `${t.anulado ? ' · Anulado' : ''}${t.saldoAplicadoCentavos > 0 ? ` · de ${dinero(t.ticketCentavos)}; ${dinero(t.saldoAplicadoCentavos)} venían del ticket ${t.sustituyeFolio}` : ''}`;
}

const OPERACION: Record<AjusteReporteDto['tipo'], { operacion: (folio: number | null) => string; tipo: string }> = {
  ticket_anulado: { operacion: (f) => `Ticket ${f}`, tipo: 'Anulado' },
  gasto_cancelado: { operacion: (f) => `Gasto ${f}`, tipo: 'Cancelado' },
  saldo_ajustado: { operacion: () => 'Saldo del corte', tipo: 'Ajustado' },
  saldo_corregido: { operacion: () => 'Saldo del corte', tipo: 'Corregido' },
};

/** Spec 057: qué decía el corte antes de corregirlo, a él o al anterior. Con un ajuste, «al cerrar» no sería cierto: `original` solo quita la corrección. */
function avisosDeCorreccion({ original: o, ...c }: NonNullable<ReporteCierreDto['efectivoEnCaja']>): string[] {
  if (!o) return [];
  const antes = c.ajusteSaldoCentavos === 0 ? 'Al cerrar' : 'Sin la corrección';
  const d = o.diferenciaCentavos;
  return [
    ...(c.correcciones > 0 ? [`Corte corregido. ${antes}, el saldo a continuar era ${dinero(o.saldoAContinuarCentavos)}.`] : []),
    ...(c.saldoInicialCorregido
      ? [`Cambió por la corrección del ${fechaConDia(c.saldoInicialCorregido.cierreFecha)}. Al cerrar, el saldo inicial era ${dinero(o.saldoInicialCentavos)} y ${d === 0 ? 'cuadraba' : `${d < 0 ? 'faltaban' : 'sobraban'} ${dinero(Math.abs(d))}`}.`]
      : []),
  ];
}

/** Una gráfica por día (R-1 o R-4): el rótulo sale del dinero (R-1) o del % (R-4) y el pie del % del mes (solo R-1). */
function graficaDiaria(r: ReporteCierreDto, dias: { dia: number; centavos: number; porcentajeDecimas: number | null; segmentos: DiaGrafica['segmentos'] }[], modo: 'total' | 'pct'): GraficaDiaria {
  const [a, m] = [Number(r.fecha.slice(0, 4)), Number(r.fecha.slice(5, 7))];
  return {
    hoy: Number(r.fecha.slice(8, 10)),
    diasDelMes: new Date(Date.UTC(a, m, 0)).getUTCDate(),
    dias: dias.map((d) => ({
      dia: d.dia,
      centavos: d.centavos,
      rotulo: modo === 'total' ? dinero(d.centavos) : d.centavos > 0 ? porcentaje(d.porcentajeDecimas) : '',
      pie: modo === 'total' && d.porcentajeDecimas !== null ? decimal(d.porcentajeDecimas) : '',
      segmentos: d.segmentos,
    })),
  };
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
      ivaIncluido: r.resultados.dia.ivaIncluido
        ? [r.resultados.dia, r.resultados.mtd, r.resultados.ytd].flatMap((t) => [RAYA, RAYA, dinero(t.ivaIncluido?.centavos ?? 0)])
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
            ...(caja.reembolsosEfectivoCentavos ? [{ etiqueta: '– Devoluciones en efectivo', valor: dinero(caja.reembolsosEfectivoCentavos) }] : []),
            // Spec 053: con desglose el saldo sale de lo contado; sin este renglón la suma no llegaría al saldo a continuar.
            ...(caja.desglose && caja.diferenciaCentavos !== 0 ? [{ etiqueta: caja.diferenciaCentavos < 0 ? '– Faltante' : '+ Sobrante', valor: dinero(Math.abs(caja.diferenciaCentavos)) }] : []),
            { etiqueta: '– Retiro para corte', valor: dinero(caja.retiroBancoCentavos) },
            ...(caja.ajusteSaldoCentavos !== 0 ? [{ etiqueta: '± Ajuste de saldo', valor: dineroConSigno(caja.ajusteSaldoCentavos) }] : []),
            ...(caja.correcciones > 0 ? [{ etiqueta: '± Correcciones', valor: dineroConSigno(caja.correccionesCentavos) }] : []),
            { etiqueta: 'Saldo a continuar', valor: dinero(caja.saldoAContinuarCentavos), total: true },
            { etiqueta: 'Contado · diferencia', valor: `${dinero(caja.contadoCentavos)} · ${diferencia}` },
            ...(caja.movimientosPosteriores > 0 ? [{ etiqueta: `Movimientos posteriores (${caja.movimientosPosteriores})`, valor: dineroConSigno(caja.efectoPosteriorCentavos) }] : []),
          ],
          sinCerrar: null,
          avisos: avisosDeCorreccion(caja),
        }
      : { titulo: 'Efectivo en caja', filas: null, sinCerrar: 'Día sin cerrar: el efectivo en caja aparece cuando se cierre el día.', avisos: [] },
    productividad: {
      encabezados: ['Clientes atendidos', 'Tickets', 'Horas, de la primera a la última', 'Tickets por hora', 'Ticket promedio'],
      valores: [
        String(r.productividad.clientesAtendidos),
        String(r.productividad.tickets),
        String(r.productividad.horasDeReloj),
        decimal(r.productividad.ticketsPorHoraDecimas),
        dinero(r.productividad.ticketPromedioCentavos),
      ],
      nota: notaProductividad(r.productividad.tickets, r.productividad.ticketsEnCaja),
    },
    horas: {
      filas: r.productividad.horas.map((h) => ({
        celdas: [`${String(h.hora).padStart(2, '0')}:00–${String(h.hora).padStart(2, '0')}:59`, String(h.clientes), String(h.tickets), dinero(h.totalCentavos)],
        vacia: h.tickets === 0,
      })),
      total: ['Total del día', String(r.productividad.clientesAtendidos), String(r.productividad.tickets), dinero(r.productividad.totalCentavos)],
      nota: NOTA_HORAS,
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
      tituloGrafica: `Recaudación por día y forma de pago · ${mesCorto(mes)}`,
      grafica:
        totalMes.totalCentavos === 0
          ? null
          : {
              metodos: r.metodos.map((m) => ({ metodo: m, etiqueta: ETIQUETA_METODO[m] })),
              datos: graficaDiaria(
                r,
                r.recaudacionDiaria.dias.map((d) => {
                  const por: Record<Metodo, number> = { efectivo: d.efectivoCentavos, tarjeta: d.tarjetaCentavos, transferencia: d.transferenciaCentavos, en_linea: d.enLineaCentavos };
                  return { dia: d.dia, centavos: d.totalCentavos, porcentajeDecimas: d.porcentajeDecimas, segmentos: r.metodos.map((metodo) => ({ metodo, centavos: por[metodo] })) };
                }),
                'total',
              ),
            },
    },
    gastoDiario: {
      titulo: `Gasto diario del mes · ${mesCorto(mes)}`,
      filas: r.gastoDiario.dias.map((d) => [String(d.dia), dinero(d.centavos), porcentaje(d.porcentajeDecimas)]),
      resaltada: r.gastoDiario.dias.length - 1,
      total: ['Total', dinero(r.gastoDiario.totalCentavos), r.gastoDiario.totalCentavos === 0 ? RAYA : '100.0 %'],
      grafica:
        r.gastoDiario.totalCentavos === 0
          ? null
          : graficaDiaria(r, r.gastoDiario.dias.map((d) => ({ dia: d.dia, centavos: d.centavos, porcentajeDecimas: d.porcentajeDecimas, segmentos: [{ metodo: 'gasto' as const, centavos: d.centavos }] })), 'pct'),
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
    ingresos: {
      filas: r.ingresosDelDia.tickets.map((t) => [String(t.folio), t.hora, t.titularNombre || RAYA, `${textoMeses(t)}${notaDeTicket(t)}`, t.ticketCentavos === 0 ? 'Sin cobro' : ETIQUETA_METODO[t.metodo], dinero(t.totalCentavos)]),
      total: [`Total del día · ${r.ingresosDelDia.tickets.length} ${r.ingresosDelDia.tickets.length === 1 ? 'ticket' : 'tickets'}`, dinero(r.ingresosDelDia.totalCentavos)],
      nota: [
        NOTA_INGRESOS,
        ...((r.resultados.dia.cargoServicio?.centavos ?? 0) > 0 ? [notaCargoServicio(dinero(r.resultados.dia.cargoServicio?.centavos ?? 0))] : []),
        ...(r.resultados.dia.ivaIncluido ? [NOTA_IVA] : []),
      ].join(' '),
    },
    reembolsos: r.reembolsosDelDia.map((x) => [
      x.hora,
      x.titularNombre ? `${x.concepto} · ${x.titularNombre}` : x.concepto,
      x.tipo === 'sobrante' ? `Entregó ${x.autorizoPor.nombre}` : x.autorizoPor.nombre,
      x.ticketFolios.join(', '),
      ETIQUETA_METODO[x.metodo],
      dinero(x.montoCentavos),
    ]),
    retenido: r.dineroRetenido.map((x) => [
      String(x.folio), `${dinero(x.cobradoCentavos)} · ${fechaCorta(x.cobradoEl)}`, dinero(x.devueltoCentavos), dinero(x.quedoCentavos),
      x.destino === 'usado' ? `Se usaron en el ticket ${x.folioNuevo}` : `Se perdieron el ${fechaCorta(r.fecha)}: nadie los usó`,
    ]),
    sinAutorizacion: {
      filas: r.anuladosSinAutorizacion.filas.map((x) => [
        x.hora, x.usuario.nombre || RAYA, x.motivo || RAYA, `${x.anulado.folio} · ${fechaCorta(x.anulado.dia)} · ${ETIQUETA_METODO[x.anulado.metodo]}`, dinero(x.anulado.totalCentavos),
        String(x.nuevo.folio), dinero(x.nuevo.totalCentavos), `${dineroConSigno(x.diferenciaCentavos)}${x.diferenciaMetodo ? ` ${ETIQUETA_METODO[x.diferenciaMetodo]}` : ''}`,
      ]),
      totales: [
        ...r.anuladosSinAutorizacion.porUsuario.map((u) => [u.usuario.nombre || RAYA, String(u.veces), dinero(u.devueltoCentavos), dinero(u.cobradoCentavos)]),
        ['Total', String(r.anuladosSinAutorizacion.total.veces), dinero(r.anuladosSinAutorizacion.total.devueltoCentavos), dinero(r.anuladosSinAutorizacion.total.cobradoCentavos)],
      ],
    },
    ajustes: {
      titulo: `Ajustes y cancelaciones del mes · ${mesCorto(mes)}`,
      filas: r.ajustes.map((a) => [
        OPERACION[a.tipo].operacion(a.folio),
        OPERACION[a.tipo].tipo,
        fechaCorta(a.fechaOperacion),
        `${fechaCorta(a.fechaAjuste)}, ${a.horaAjuste}`,
        dinero(a.anteriorCentavos),
        dinero(a.nuevoCentavos),
        dineroConSigno(a.diferenciaCentavos),
        `${a.fechaAjuste === r.fecha ? 'Hecho este día. ' : ''}${a.motivo || RAYA}`,
      ]),
    },
  };
}
