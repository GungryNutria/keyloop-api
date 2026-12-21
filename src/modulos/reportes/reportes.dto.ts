import { IsISO8601, IsOptional, Matches } from 'class-validator';
import { ReembolsoDelDiaDto } from '../cierres/cierres.dto';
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
   * gastos − reembolsos − retiro = saldo calculado.
   */
  reembolsosEfectivoCentavos?: number;
  retiroBancoCentavos!: number;
  /** Esperado − retiro (D-1 de la 011). */
  saldoCalculadoCentavos!: number;
  /** 0 si el cierre no tiene ajuste. */
  ajusteSaldoCentavos!: number;
  /** Saldo calculado + ajuste. */
  saldoAContinuarCentavos!: number;
  contadoCentavos!: number;
  /** Contado − esperado: negativo si faltó, positivo si sobró. */
  diferenciaCentavos!: number;
  /** Cuántos movimientos posteriores al cierre hay (anulaciones, cobros y cancelaciones), en vivo. */
  movimientosPosteriores!: number;
  /** Efecto de esos movimientos en la caja, con signo. */
  efectoPosteriorCentavos!: number;
}

/** Productividad del día (R-5, D-2, D-11), por hora de reloj en la zona de la privada, con tickets vigentes. */
export class HoraProductividadDto {
  /** Hora local, 0..23. */
  hora!: number;
  tickets!: number;
  totalCentavos!: number;
  ticketPromedioCentavos!: number;
}

export class ProductividadDto {
  /** Titulares distintos con al menos un ticket vigente en el día. */
  clientesAtendidos!: number;
  tickets!: number;
  totalCentavos!: number;
  /** Horas de reloj con al menos un ticket vigente: el denominador de `ticketsPorHoraDecimas`. */
  horasConActividad!: number;
  /** Tickets por hora con actividad (promedio), en décimas; 0 si no hubo tickets. */
  ticketsPorHoraDecimas!: number;
  /** Ticket promedio con centavos; 0 si no hubo tickets. */
  ticketPromedioCentavos!: number;
  /** Solo las horas con tickets, ordenadas. */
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
  /** Spec 019: los reembolsos aprobados ese día (efectivo y transferencia), en vivo; solo el efectivo resta en "Efectivo en caja". */
  reembolsosDelDia!: ReembolsoDelDiaDto[];
}
