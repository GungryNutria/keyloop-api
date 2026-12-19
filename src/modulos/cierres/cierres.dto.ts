import { IsInt, IsISO8601, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import { PersonaDto } from '../solicitudes/solicitudes.dto';

const FECHA = /^\d{4}-\d{2}-\d{2}$/;
const fechaFormato = { context: { mensaje: 'La fecha va como AAAA-MM-DD.' } };
const fechaExiste = { context: { mensaje: 'La fecha no existe.' } };
// Constante y no `-Number.MAX_SAFE_INTEGER` en línea: el plugin de @nestjs/swagger truena al clonar un negativo que no es
// literal y omite la propiedad entera de openapi.json sin avisar (lo cuida `src/comun/openapi-contrato.spec.ts`).
const MIN_CENTAVOS_CON_SIGNO = -Number.MAX_SAFE_INTEGER;

export class ConsultaCierreDiaDto {
  /** Día local de la privada (AAAA-MM-DD); por omisión, hoy en su zona horaria. Un día futuro da 422 `FECHA_FUTURA`. */
  @IsOptional() @Matches(FECHA, fechaFormato) @IsISO8601({ strict: true }, fechaExiste)
  fecha?: string;
}

/**
 * Cerrar la caja de un día (spec 011, R-5, D-3, D-4, D-11). Los cierres van en orden: 409 `DIA_CERRADO`, 409 `CIERRE_FUERA_DE_ORDEN`,
 * 422 `FECHA_FUTURA`; 409 `AJUSTE_PENDIENTE` si el último cierre tiene un ajuste por autorizar.
 */
export class CerrarDiaDto {
  /** Día local a cerrar (AAAA-MM-DD). */
  @Matches(FECHA, fechaFormato) @IsISO8601({ strict: true }, fechaExiste)
  fecha!: string;
  /** El esperado en caja que vio el usuario (D-11). Si el servidor calcula otro (entró un movimiento), 409 `CIFRAS_CAMBIARON`. */
  @IsInt() @Min(MIN_CENTAVOS_CON_SIGNO) @Max(Number.MAX_SAFE_INTEGER) esperadoCentavos!: number;
  /** Efectivo contado antes del retiro. */
  @IsInt() @Min(0) @Max(Number.MAX_SAFE_INTEGER) contadoCentavos!: number;
  /** No puede ser mayor que lo contado (422 `RETIRO_MAYOR_QUE_CONTADO`). */
  @IsInt() @Min(0) @Max(Number.MAX_SAFE_INTEGER) retiroBancoCentavos!: number;
  /** Obligatorias si la diferencia ≠ 0 (422 `OBSERVACIONES_REQUERIDAS`), hasta 300 caracteres. */
  @IsOptional() @IsString() @MaxLength(300) observaciones?: string;
  /**
   * Solo en el primer cierre de la privada (R-3), que hace un administrador: el efectivo con el que arrancó la caja. Falta en el primer
   * cierre: 422 `SALDO_INICIAL_REQUERIDO`; si ya hay cierres: 422 `SALDO_INICIAL_NO_APLICA` (el saldo se arrastra).
   */
  @IsOptional() @IsInt() @Min(0) @Max(Number.MAX_SAFE_INTEGER) saldoInicialCentavos?: number;
}

/** Ajuste de saldo del último cierre (D-6): el administrador lo aplica directo; el supervisor crea una solicitud `cierre_ajuste`. */
export class AjusteCierreDto {
  /** El ajuste acumulado del cierre (saldo correcto − saldo calculado), con signo; no un incremento sobre el ajuste anterior. */
  @IsInt() @Min(MIN_CENTAVOS_CON_SIGNO) @Max(Number.MAX_SAFE_INTEGER) ajusteCentavos!: number;
  /** Obligatorio (si falta o va vacío, 422 `MOTIVO_REQUERIDO`), hasta 300 caracteres. */
  @IsOptional() @IsString() @MaxLength(300) motivo?: string;
}

export class DiaSinCerrarDto {
  fecha!: string;
  efectivoCentavos!: number;
  gastosCentavos!: number;
  /** Spec 019: solo si ese día hubo reembolsos en efectivo. */
  reembolsosCentavos?: number;
  /** Efectivo − gastos − reembolsos en efectivo. */
  netoCentavos!: number;
}

export class SaldoInicialDto {
  centavos!: number;
  /** `captura`: el primer cierre, capturado por un administrador; `arrastre`: el saldo a continuar del último cierre más los días sin cerrar. */
  origen!: 'captura' | 'arrastre';
  /** Fecha del cierre del que se arrastra; nula en `captura`. */
  desdeCierre!: string | null;
  /** Los días sin cerrar entre ese cierre y este día (solo los que tuvieron movimientos), con su neto. */
  diasSinCerrar!: DiaSinCerrarDto[];
}

export class AjusteAplicadoDto {
  motivo!: string;
  /** Quien lo pidió (el supervisor de la solicitud, o el administrador que lo aplicó directo). */
  solicitadoPor!: PersonaDto;
  /** El administrador que lo aplicó o autorizó. */
  autorizoPor!: PersonaDto;
  en!: string;
}

/** Las cifras de un día cerrado, tal como quedaron (más el ajuste de saldo, que no cambia el snapshot). */
export class CierreDto {
  id!: string;
  fecha!: string;
  contadoCentavos!: number;
  diferenciaCentavos!: number;
  retiroBancoCentavos!: number;
  /** Esperado − retiro (D-1). */
  saldoCalculadoCentavos!: number;
  ajusteSaldoCentavos!: number;
  /** Saldo calculado + ajuste: el saldo inicial que arrastra el día siguiente. */
  saldoAContinuarCentavos!: number;
  observaciones!: string | null;
  cerradoPor!: PersonaDto;
  cerradoEn!: string;
  /** Nulo si el cierre no tiene ajuste. */
  ajuste!: AjusteAplicadoDto | null;
}

export class MovimientoPosteriorDto {
  /** `ticket_anulado`, `ticket_cobrado` (cobrado después del cierre) o `gasto_cancelado`. */
  tipo!: 'ticket_anulado' | 'ticket_cobrado' | 'gasto_cancelado';
  folio!: number | null;
  /** Método del ticket; nulo en `gasto_cancelado` (todo gasto es en efectivo). `en_linea` (spec 020 F2): un pago en línea, efecto 0. */
  metodo!: 'efectivo' | 'tarjeta' | 'transferencia' | 'en_linea' | null;
  montoCentavos!: number;
  /** Instante del movimiento (ISO 8601). */
  en!: string;
  /** Hora local de la privada (HH:mm). */
  hora!: string;
  /** Efecto en la caja, con signo: negativo si se anuló un ticket en efectivo; 0 en tickets que no son en efectivo. */
  efectoCentavos!: number;
}

/** Spec 019: un reembolso del día, registrado al aprobar una solicitud de suspensión (no se captura en el corte). */
export class ReembolsoDelDiaDto {
  id!: string;
  /** Instante en que se aprobó (ISO 8601). */
  en!: string;
  /** Hora local de la privada (HH:mm). */
  hora!: string;
  /** "Suspensión del TAG 10000001" o "Suspensión de la casa NOR-A-101". */
  concepto!: string;
  /** El titular del TAG; nulo en una casa. */
  titularNombre!: string | null;
  autorizoPor!: PersonaDto;
  /** Solo el efectivo resta del esperado en caja. */
  metodo!: 'efectivo' | 'transferencia';
  montoCentavos!: number;
  /** Folios de los tickets de donde sale el reembolso. */
  ticketFolios!: number[];
}

export class AjustePendienteDto {
  solicitudId!: string;
  cierreId!: string;
  cierreFecha!: string;
  /** El ajuste acumulado que quedaría al autorizarlo. */
  ajusteCentavos!: number;
}

/** `GET /cierres/dia` (API-1): el corte de un día, en vivo si está abierto o del snapshot si está cerrado. */
export class CierreDiaDto {
  fecha!: string;
  /** Hoy en la zona de la privada (el máximo que se puede consultar o cerrar). */
  hoy!: string;
  /**
   * `abierto`: se puede cerrar; `cerrado`: tiene su cierre; `fueraDeOrden`: no tiene cierre y ya hay uno posterior (o es anterior al
   * primer cierre): solo lectura, no se cierra.
   */
  estado!: 'abierto' | 'cerrado' | 'fueraDeOrden';
  /** Primer cierre de la privada: lo hace un administrador capturando el saldo inicial. */
  requiereSaldoInicial!: boolean;
  /** Nulo si se requiere capturarlo o si el día es anterior al primer cierre. En un día cerrado, el del snapshot. */
  saldoInicial!: SaldoInicialDto | null;
  efectivoCobradoCentavos!: number;
  gastosEfectivoCentavos!: number;
  /** Spec 019: reembolsos en efectivo del día (del cierre si está cerrado). */
  reembolsosEfectivoCentavos!: number;
  /** Spec 019: todos los reembolsos del día (efectivo y transferencia), por hora. */
  reembolsos!: ReembolsoDelDiaDto[];
  /**
   * Saldo inicial + efectivo − gastos − reembolsos en efectivo; nulo si no hay saldo inicial. Es el que se manda como `esperadoCentavos`
   * al cerrar.
   */
  esperadoCentavos!: number | null;
  /** Tickets vigentes en efectivo del día (del snapshot si está cerrado). */
  ticketsEfectivo!: number;
  gastosRegistrados!: number;
  /** Gastos del día cancelados (en un día cerrado, sin los que salen como movimiento posterior). */
  gastosCancelados!: number;
  /** Nulo si el día no está cerrado. */
  cierre!: CierreDto | null;
  /** Solo en un día cerrado; vacío si no hay. */
  movimientosPosteriores!: MovimientoPosteriorDto[];
  efectoPosteriorCentavos!: number;
  /** Saldo calculado + efecto de los movimientos posteriores; nulo si el día no está cerrado. */
  saldoConMovimientosCentavos!: number | null;
  /** El ajuste por autorizar que afecta este día: el de su cierre, o (día abierto) el del último cierre, que impide cerrar. */
  ajustePendiente!: AjustePendienteDto | null;
  /** El día cerrado es el último cierre de la privada (solo ese se ajusta). */
  esUltimoCierre!: boolean;
  /** Fecha del último cierre de la privada; nula si no hay cierres. */
  ultimoCierreFecha!: string | null;
  /** Fecha del primer cierre de la privada; nula si no hay cierres. */
  primerCierreFecha!: string | null;
}
