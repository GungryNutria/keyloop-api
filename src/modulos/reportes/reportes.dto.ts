import { IsISO8601, IsOptional, Matches } from 'class-validator';
import { AnuladosSinAutorizacionDto, DineroRetenidoDto, OriginalDto, PiezasAjusteDto, PiezasDto, ReembolsoDelDiaDto, SaldoInicialCorregidoDto } from '../cierres/cierres.dto';
import { PersonaDto } from '../solicitudes/solicitudes.dto';

/**
 * Contrato del reporte de cierre (spec 012, API-5, D-3, D-8, D-10, D-11). El redondeo ya viene hecho: los porcentajes y promedios
 * viajan en décimas enteras (`444` = 44.4) y el dinero en centavos; la web y el PDF solo formatean. Un porcentaje es nulo cuando su
 * total es 0 (se pinta "—", sin dividir entre cero).
 */

export class ConsultaReporteCierreDto {
  /** Día local de la privada (AAAA-MM-DD); por omisión, hoy en su zona horaria. Un día futuro da 422 `FECHA_FUTURA`. */
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { context: { mensaje: 'La fecha va como AAAA-MM-DD.' } })
  @IsISO8601({ strict: true }, { context: { mensaje: 'La fecha no existe.' } })
  fecha?: string;
}

export class FilaResultadoDto {
  /** Método de pago de la fila. */
  etiqueta!: 'efectivo' | 'tarjeta' | 'transferencia' | 'en_linea';
  /** `[ingresos, −gastos]` en centavos; los gastos (siempre en efectivo) van en negativo y son 0 en los otros métodos. */
  valores!: number[];
  /** Neto de la fila: ingresos − gastos. */
  total!: number;
}

/** Un método dentro de la fila "− Reembolsos" (spec 019). */
export class ReembolsoMetodoDto {
  /** `en_linea` (T-0 019): las devoluciones a la tarjeta por Openpay, el día en que se hicieron; no salen de la caja ni del corte. */
  metodo!: 'efectivo' | 'transferencia' | 'en_linea';
  /** En negativo (sale dinero); 0 si en este periodo no hubo reembolsos con ese método. */
  centavos!: number;
}

/**
 * Fila "− Reembolsos" (spec 019), antes del Total: solo en la columna Neto, con su desglose por método. No cambia el neto de cada
 * método; el Total la descuenta.
 */
export class ReembolsosResultadoDto {
  /** Suma del periodo, en negativo (efectivo y transferencia). */
  totalCentavos!: number;
  /** Los métodos con algún reembolso en el año (YTD), en el orden efectivo, transferencia, en línea; los mismos en DÍA, MTD y YTD. */
  porMetodo!: ReembolsoMetodoDto[];
}

/**
 * Spec 025: el renglón informativo «Cargo por servicio en línea» (SPEI). Lo cobra InnovAccess aparte del ticket: no es ingreso de la
 * privada, así que no entra en `filas`, `totalesColumna` ni `granTotal`.
 */
export class CargoServicioResultadoDto {
  /** Suma del periodo (tickets vigentes), en positivo. */
  centavos!: number;
}

/** `TablaConTotales` de un periodo (D-10): fila y columna de total. Nunca hay un total entre periodos. */
export class TablaResultadosDto {
  /** Una fila por método de `metodos`, en el orden efectivo, tarjeta, transferencia, en línea. */
  filas!: FilaResultadoDto[];
  /**
   * Spec 019: la fila "− Reembolsos". Solo aparece si hubo reembolsos en el año (YTD), y entonces en los 3 periodos (con 0 donde no
   * hubo); sin reembolsos la tabla es la de siempre.
   */
  reembolsos?: ReembolsosResultadoDto;
  /** `[ingresos, −gastos]` del periodo (no incluyen los reembolsos). */
  totalesColumna!: number[];
  /**
   * Spec 025: el cargo por servicio en línea del periodo, informativo y fuera del `granTotal`. Solo aparece si hubo cargos en el año (YTD), y
   * entonces en los 3 periodos (con 0 donde no hubo); sin cargos la tabla es la de siempre.
   */
  cargoServicio?: CargoServicioResultadoDto;
  /**
   * Spec 044: el IVA de los tickets vigentes con factura emitidos en el periodo. Informativo: no se suma, y puede no coincidir con lo que entró (un ticket
   * pagado con el saldo de un anulado lleva su IVA completo aunque ese día entrara menos; un anulado que conserva su cobro no lo lleva). Solo aparece si hubo
   * en el año (YTD), y entonces en los 3 periodos.
   */
  ivaIncluido?: CargoServicioResultadoDto;
  /** Total del periodo: ingresos − gastos − reembolsos (efectivo, transferencia y en línea). Sin reembolsos, el neto de siempre. */
  granTotal!: number;
}

export class ResultadosDto {
  dia!: TablaResultadosDto;
  mtd!: TablaResultadosDto;
  ytd!: TablaResultadosDto;
}

export class SegmentoPagoDto {
  metodo!: 'efectivo' | 'tarjeta' | 'transferencia' | 'en_linea';
  centavos!: number;
  /** % sobre el gran total, en décimas; nulo si el gran total es 0. */
  porcentajeDecimas!: number | null;
}

/** Un pastel (R-2, R-3): los segmentos de `metodos` y el gran total, que es la suma exacta de sus segmentos. */
export class FormaDePagoPeriodoDto {
  segmentos!: SegmentoPagoDto[];
  granTotalCentavos!: number;
}

export class FormaDePagoDto {
  dia!: FormaDePagoPeriodoDto;
  mtd!: FormaDePagoPeriodoDto;
  ytd!: FormaDePagoPeriodoDto;
}

/** Spec 053: el corte por billetes y monedas, de mayor a menor denominación. */
export class DesgloseEnCajaDto {
  contado!: PiezasDto[];
  /** Vacío si no hubo retiro. */
  retiro!: PiezasDto[];
  /** Quien recibió el retiro para corte; nulo si no hubo. */
  retiroRecibe!: string | null;
  /** Con signo; vacío si no hay ajuste. */
  ajuste!: PiezasAjusteDto[];
  /** Spec 057: con signo; vacío si no hay correcciones. */
  correccion!: PiezasAjusteDto[];
  /** Contado − retiro + ajuste + corrección: suma `saldoAContinuarCentavos`. */
  saldo!: PiezasDto[];
}

/** Del snapshot del cierre (D-8): es lo único del reporte que no se recalcula en vivo; los movimientos posteriores sí. */
export class EfectivoEnCajaDto {
  cerradoPor!: PersonaDto;
  /** Instante del cierre (ISO 8601). */
  cerradoEn!: string;
  /** Hora local del cierre en la zona de la privada (HH:mm), para el título `Efectivo en caja · al cierre, HH:mm`. */
  horaCierre!: string;
  saldoInicialCentavos!: number;
  efectivoCobradoCentavos!: number;
  gastosEfectivoCentavos!: number;
  /**
   * Spec 019: reembolsos en efectivo del día (salen de la caja), del cierre; solo aparece si los hubo. Saldo inicial + efectivo −
   * gastos − reembolsos − retiro = saldo calculado (con `desglose`, más la diferencia).
   */
  reembolsosEfectivoCentavos?: number;
  retiroBancoCentavos!: number;
  /** Esperado − retiro (D-1 de la 011); con `desglose`, contado − retiro (spec 053). */
  saldoCalculadoCentavos!: number;
  /** 0 si el cierre no tiene ajuste. */
  ajusteSaldoCentavos!: number;
  /** Spec 057: suma de las correcciones, con signo; 0 si no hay. */
  correccionesCentavos!: number;
  /** Spec 057: cuántas correcciones tiene el corte. */
  correcciones!: number;
  /** Saldo calculado + ajuste + correcciones. */
  saldoAContinuarCentavos!: number;
  /** Spec 057: las cifras sin las correcciones; nulo si el corte no se corrigió ni cambió por corregir el anterior. */
  original!: OriginalDto | null;
  /** Spec 057: nulo si el saldo inicial es con el que se cerró. */
  saldoInicialCorregido!: SaldoInicialCorregidoDto | null;
  contadoCentavos!: number;
  /** Contado − esperado: negativo si faltó, positivo si sobró. */
  diferenciaCentavos!: number;
  /** Cuántos movimientos posteriores al cierre hay (anulaciones, cobros y cancelaciones), en vivo. */
  movimientosPosteriores!: number;
  /** Efecto de esos movimientos en la caja, con signo. */
  efectoPosteriorCentavos!: number;
  /** Spec 053: solo si el corte se contó por billetes y monedas; sin él, el corte se muestra «sin desglose». */
  desglose?: DesgloseEnCajaDto;
}

/**
 * Productividad del día (R-5, D-2; spec 037 sustituye D-11), por hora de reloj en la zona de la privada, con tickets vigentes. `horas`
 * trae todas las horas desde la primera hasta la última con cobros en caja (las vacías en cero) y, además, la hora propia de un pago en
 * línea que cae fuera de ese horario.
 */
export class HoraProductividadDto {
  /** Hora local, 0..23. */
  hora!: number;
  /** Tickets vigentes de esa hora, en caja y en línea; 0 en una hora vacía. */
  tickets!: number;
  totalCentavos!: number;
  /** Ticket promedio de la hora con centavos; 0 si no hubo tickets. */
  ticketPromedioCentavos!: number;
  /**
   * Spec 037 (R-2): titulares distintos con ticket vigente en esa hora. NO se suma entre horas: quien pagó a las 10 y a las 17 cuenta en
   * ambas; el total del día es `ProductividadDto.clientesAtendidos`.
   */
  clientes!: number;
}

export class ProductividadDto {
  /** Titulares distintos con al menos un ticket vigente en el día (una sola vez, no es la suma de `horas[].clientes`). */
  clientesAtendidos!: number;
  /** Tickets vigentes del día, en caja y en línea (la suma de `horas[].tickets`). */
  tickets!: number;
  totalCentavos!: number;
  /**
   * Horas de reloj con al menos un ticket vigente (en caja o en línea). Desde la spec 037 YA NO es el denominador de
   * `ticketsPorHoraDecimas`: ese es `horasDeReloj`. Se conserva igual de verdadero y sin cambio de tipo para la web que ya lo lee.
   */
  horasConActividad!: number;
  /** Spec 037: tickets cobrados en caja (todos menos `en_linea`): el numerador de `ticketsPorHoraDecimas`. */
  ticketsEnCaja!: number;
  /**
   * Spec 037: horas de reloj de la primera a la última con cobros en caja, contando las vacías (`ultimaHora - primeraHora + 1`): el
   * denominador de `ticketsPorHoraDecimas`. 0 si no hubo cobros en caja (por ejemplo, un día con solo pagos en línea).
   */
  horasDeReloj!: number;
  /** Spec 037: primera hora (0..23) con un cobro en caja; nula si no hubo. Un pago en línea no la fija. */
  primeraHora!: number | null;
  /** Spec 037: última hora (0..23) con un cobro en caja; nula si no hubo. Un pago en línea no la fija. */
  ultimaHora!: number | null;
  /** Spec 037 (sustituye D-11): `ticketsEnCaja ÷ horasDeReloj`, en décimas; 0 si no hubo cobros en caja. */
  ticketsPorHoraDecimas!: number;
  /** Ticket promedio con centavos (todos los tickets del día); 0 si no hubo tickets. */
  ticketPromedioCentavos!: number;
  /** Spec 037: todas las horas del rango (vacías en cero), más la hora de un pago en línea fuera de él; ascendentes. */
  horas!: HoraProductividadDto[];
}

export class DiaRecaudacionDto {
  /** Día del mes (1..31). */
  dia!: number;
  fecha!: string;
  efectivoCentavos!: number;
  tarjetaCentavos!: number;
  transferenciaCentavos!: number;
  /** Spec 020 F2: los pagos en línea (0 si no hubo); el total del día los incluye. */
  enLineaCentavos!: number;
  totalCentavos!: number;
  /** % del total del mes, en décimas; nulo si el mes va en 0. */
  porcentajeDecimas!: number | null;
}

export class TotalRecaudacionDto {
  efectivoCentavos!: number;
  tarjetaCentavos!: number;
  transferenciaCentavos!: number;
  /** Spec 020 F2: los pagos en línea (0 si no hubo); el total del día los incluye. */
  enLineaCentavos!: number;
  totalCentavos!: number;
}

/** Recaudación diaria MTD (R-6): del día 1 al día del reporte, incluidos los días en cero. */
export class RecaudacionDiariaDto {
  dias!: DiaRecaudacionDto[];
  total!: TotalRecaudacionDto;
}

export class GastoMesDto {
  /** AAAA-MM. */
  mes!: string;
  /** Nulo si el mes es anterior a `datosDesde` ("Sin datos"). */
  centavos!: number | null;
  /** % del gasto del año, en décimas; nulo si el mes no tiene datos o el año va en 0. */
  porcentajeDecimas!: number | null;
}

/** Gasto YTD por mes (R-4): de enero al mes del reporte. */
export class GastosYtdDto {
  meses!: GastoMesDto[];
  totalCentavos!: number;
}

export class GastoDelDiaDto {
  folio!: number;
  /** Hora local de captura (HH:mm). */
  hora!: string;
  concepto!: string;
  autorizo!: string | null;
  registradoPor!: PersonaDto;
  estado!: 'registrado' | 'cancelado';
  montoCentavos!: number;
}

export class GastosDelDiaDto {
  /** Todos los gastos del día (también los cancelados), por folio. */
  items!: GastoDelDiaDto[];
  /** Suma de los `registrado` (sin cancelados). */
  totalCentavos!: number;
}

/** Spec 037 (R-3): un tramo de meses cubiertos (AAAA-MM), ya unido con los contiguos o traslapados de su ticket. */
export class PeriodoMesesDto {
  /** AAAA-MM del primer mes. */
  desde!: string;
  /** AAAA-MM del último mes (igual a `desde` si es un solo mes). */
  hasta!: string;
}

/** Spec 037 (R-3): un ticket del día, un renglón de «Ingresos del día»; también los anulados que conservan su cobro (spec 043, `anulado`). */
export class TicketDelDiaDto {
  folio!: number;
  /** Hora local de la privada (HH:mm). */
  hora!: string;
  /** Titular del ticket (vacío si ya no existe). */
  titularNombre!: string;
  /**
   * Meses cubiertos por los renglones del ticket: unidos si son contiguos o se traslapan (TAG A dic y TAG B dic-mar: un solo
   * `dic 2026 – mar 2027`) y separados si hay hueco; ordenados. Vacío si el ticket no cubre meses (solo TAG nuevo, reposición o porta TAG).
   */
  periodos!: PeriodoMesesDto[];
  /**
   * Conceptos de alta que lleva el ticket, en este orden: `nuevo_tag`, `porta_tag`, `reposicion`. Un ticket puede traer periodos Y
   * conceptos (se muestran ambos: «dic 2026 · TAG nuevo»).
   */
  conceptos!: ('nuevo_tag' | 'porta_tag' | 'reposicion')[];
  metodo!: 'efectivo' | 'tarjeta' | 'transferencia' | 'en_linea';
  /**
   * Lo que entró ese día (spec 043): el importe del ticket (con descuento, ajuste e IVA; sin el cargo por servicio SPEI) menos el saldo que
   * venía del anulado al que sustituye. Puede ser 0.
   */
  totalCentavos!: number;
  /** Spec 043: el importe completo del ticket: `totalCentavos` + `saldoAplicadoCentavos`. En 0 es una entrega sin cobro (spec 042): `metodo` no aplica y no cuenta en la productividad. */
  ticketCentavos!: number;
  /** Spec 043: lo que venía del ticket `sustituyeFolio` y no se suma otra vez; 0 en los demás. */
  saldoAplicadoCentavos!: number;
  sustituyeFolio!: number | null;
  /** Spec 043: ya está anulado, pero su cobro sigue contando en este día; lo devuelto sale el día en que se entregó. */
  anulado!: boolean;
}

/** Spec 037 (R-3): los tickets del día por folio, cada uno con lo que entró. Los anulados de antes de la 043 y los pagos en línea anulados no salen aquí (están en `ajustes`). */
export class IngresosDelDiaDto {
  tickets!: TicketDelDiaDto[];
  /** Suma de `tickets[].totalCentavos`; igual a `resultados.dia.totalesColumna[0]` y a `productividad.totalCentavos`. */
  totalCentavos!: number;
}

/** Spec 037 (R-4): el gasto registrado de un día del mes. */
export class DiaGastoDto {
  /** Día del mes (1..31). */
  dia!: number;
  fecha!: string;
  /** Gastos registrados ese día (sin cancelados); 0 si no hubo. */
  centavos!: number;
  /** % del gasto del mes, en décimas; nulo si el mes va en 0. */
  porcentajeDecimas!: number | null;
}

/** Spec 037 (R-4): gasto diario del mes, del día 1 al día del reporte (los días en cero incluidos). */
export class GastoDiarioDto {
  dias!: DiaGastoDto[];
  /** Igual a `-resultados.mtd.totalesColumna[1]` y al mes del reporte en `gastosYtdPorMes`. */
  totalCentavos!: number;
}

/**
 * Spec 037 (R-5): un ajuste o cancelación. Entra si se hizo entre el día 1 del mes del reporte y el día del reporte, o si es sobre una
 * operación de ese mismo rango. Los reembolsos por suspensión y las devoluciones en línea NO son ajustes (van en `reembolsosDelDia`).
 */
export class AjusteReporteDto {
  /** `ticket_anulado`, `gasto_cancelado`, `saldo_ajustado` (ajuste del saldo a continuar de un corte) o `saldo_corregido` (spec 057: una corrección). */
  tipo!: 'ticket_anulado' | 'gasto_cancelado' | 'saldo_ajustado' | 'saldo_corregido';
  /** Folio del ticket o del gasto; nulo en `saldo_ajustado` y `saldo_corregido`. */
  folio!: number | null;
  /** Día de la operación (AAAA-MM-DD): el del ticket o gasto, o el del corte ajustado o corregido. */
  fechaOperacion!: string;
  /** Día local del ajuste (AAAA-MM-DD). */
  fechaAjuste!: string;
  /** Hora local del ajuste (HH:mm). */
  horaAjuste!: string;
  /** Total del ticket, monto del gasto o saldo a continuar antes del ajuste. */
  anteriorCentavos!: number;
  /**
   * 0 en un gasto cancelado; en un ticket anulado, lo que no se devolvió al anularlo (spec 043; 0 en los de antes y en los pagos en línea); en un
   * saldo ajustado o corregido, el saldo a continuar nuevo.
   */
  nuevoCentavos!: number;
  /** `nuevoCentavos - anteriorCentavos`. */
  diferenciaCentavos!: number;
  /** Texto libre de hasta 300 caracteres (puede traer nombres); nulo si no hay. */
  motivo!: string | null;
}

/** `GET /reportes/cierre` (API-5): el reporte del día, recalculado en vivo (D-8). El PDF sale de estos mismos datos (R-9). */
export class ReporteCierreDto {
  /** Día del reporte (AAAA-MM-DD). */
  fecha!: string;
  /** Hoy en la zona de la privada (el máximo que se puede consultar). */
  hoy!: string;
  privada!: PersonaDto;
  empresa!: string;
  zonaHoraria!: string;
  /** `cerrado` si el día tiene su cierre (011); si no, `abierto` ("Día sin cerrar"). */
  estado!: 'abierto' | 'cerrado';
  /** Primer día del MTD (día 1 del mes del reporte). */
  mtdDesde!: string;
  /** Primer día del YTD (1 de enero del año del reporte). */
  ytdDesde!: string;
  /** Fecha local del primer ticket o gasto de la privada; nula si no hay ninguno. Antes de ella el YTD no tiene datos. */
  datosDesde!: string | null;
  /**
   * Filas de las 3 tablas y los 3 pasteles: métodos activos más los que tienen tickets en el YTD (y efectivo si hay gastos). `en_linea`
   * (spec 020 F2) nunca es activo: aparece solo si hubo pagos en línea en el YTD.
   */
  metodos!: ('efectivo' | 'tarjeta' | 'transferencia' | 'en_linea')[];
  resultados!: ResultadosDto;
  formaDePago!: FormaDePagoDto;
  /** Nulo si el día no está cerrado. */
  efectivoEnCaja!: EfectivoEnCajaDto | null;
  productividad!: ProductividadDto;
  recaudacionDiaria!: RecaudacionDiariaDto;
  gastosYtdPorMes!: GastosYtdDto;
  gastosDelDia!: GastosDelDiaDto;
  /** El dinero que salió ese día (efectivo y transferencia): reembolsos (spec 019) y devoluciones de tickets anulados (spec 043), en vivo; solo el efectivo resta en "Efectivo en caja". */
  reembolsosDelDia!: ReembolsoDelDiaDto[];
  /** Spec 043: «Dinero que se quedó de tickets anulados»: informativo, no entra en ninguna suma; vacío si no hay. */
  dineroRetenido!: DineroRetenidoDto[];
  /** Spec 052: «Anulados y cobrados de nuevo sin autorización» del día, en vivo; informativo (el mismo que el corte). */
  anuladosSinAutorizacion!: AnuladosSinAutorizacionDto;
  /** Spec 037 (R-3): un renglón por ticket vigente del día, por folio. */
  ingresosDelDia!: IngresosDelDiaDto;
  /** Spec 037 (R-4): el gasto de cada día del mes, del 1 al día del reporte. */
  gastoDiario!: GastoDiarioDto;
  /** Spec 037 (R-5): ajustes y cancelaciones del mes, por fecha y hora del ajuste (ascendente). */
  ajustes!: AjusteReporteDto[];
}
