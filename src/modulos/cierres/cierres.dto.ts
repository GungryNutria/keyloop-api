import { ApiProperty, OmitType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsDefined, IsIn, IsInt, IsISO8601, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, NotEquals, ValidateIf, ValidateNested } from 'class-validator';
import { DENOMINACIONES, MAX_PIEZAS } from '../../core/denominaciones';
import { PersonaDto } from '../solicitudes/solicitudes.dto';

const FECHA = /^\d{4}-\d{2}-\d{2}$/;
const fechaFormato = { context: { mensaje: 'La fecha va como AAAA-MM-DD.' } };
const fechaExiste = { context: { mensaje: 'La fecha no existe.' } };
// Constante y no `-Number.MAX_SAFE_INTEGER` en línea: el plugin de @nestjs/swagger truena al clonar un negativo que no es
// literal y omite la propiedad entera de openapi.json sin avisar (lo cuida `src/comun/openapi-contrato.spec.ts`).
const MIN_CENTAVOS_CON_SIGNO = -Number.MAX_SAFE_INTEGER;
const MIN_PIEZAS_CON_SIGNO = -MAX_PIEZAS;

/** Spec 053: cuántos billetes o monedas hay de una denominación. Las que están en 0 se pueden omitir; en las respuestas no vienen. */
export class PiezasDto {
  /** Valor del billete o la moneda, en centavos: de 100000 ($1000) a 50 (50¢). */
  @ApiProperty({ enum: DENOMINACIONES, type: Number })
  @IsIn(DENOMINACIONES) denominacionCentavos!: number;
  @IsInt() @Min(0) @Max(MAX_PIEZAS) cantidad!: number;
}

/** Spec 053: las piezas que un ajuste suma (positivas) o quita (negativas) de una denominación. */
export class PiezasAjusteDto {
  /** Valor del billete o la moneda, en centavos: de 100000 ($1000) a 50 (50¢). */
  @ApiProperty({ enum: DENOMINACIONES, type: Number })
  @IsIn(DENOMINACIONES) denominacionCentavos!: number;
  @IsInt() @Min(MIN_PIEZAS_CON_SIGNO) @Max(MAX_PIEZAS) cantidad!: number;
}

export class ConsultaCierreDiaDto {
  /** Día local de la privada (AAAA-MM-DD); por omisión, hoy en su zona horaria. Un día futuro da 422 `FECHA_FUTURA`; al cajero, otro día que no sea hoy, 403 `SOLO_DIA_DE_HOY`. */
  @IsOptional() @Matches(FECHA, fechaFormato) @IsISO8601({ strict: true }, fechaExiste)
  fecha?: string;
}

/**
 * Cerrar la caja de un día (spec 011, R-5, D-3, D-4, D-11). Los cierres van en orden: 409 `DIA_CERRADO`, 409 `CIERRE_FUERA_DE_ORDEN`,
 * 422 `FECHA_FUTURA`; 409 `AJUSTE_PENDIENTE` si el último cierre tiene un ajuste por autorizar.
 */
export class CerrarDiaDto {
  /** Día local a cerrar (AAAA-MM-DD). El cajero solo cierra hoy (403 `SOLO_DIA_DE_HOY`; spec 053, D9). */
  @Matches(FECHA, fechaFormato) @IsISO8601({ strict: true }, fechaExiste)
  fecha!: string;
  /** El esperado en caja que vio el usuario (D-11). Si el servidor calcula otro (entró un movimiento), 409 `CIFRAS_CAMBIARON`. */
  @IsInt() @Min(MIN_CENTAVOS_CON_SIGNO) @Max(Number.MAX_SAFE_INTEGER) esperadoCentavos!: number;
  /** Efectivo contado antes del retiro: la suma de `contadoDesglose` (422 `DESGLOSE_NO_COINCIDE`). */
  @IsInt() @Min(0) @Max(Number.MAX_SAFE_INTEGER) contadoCentavos!: number;
  /**
   * El retiro para corte (spec 053), solo en efectivo; 0 si no hay. No puede ser mayor que lo contado, tampoco por denominación (422
   * `RETIRO_MAYOR_QUE_CONTADO`, con `detalles.denominaciones`).
   */
  @IsInt() @Min(0) @Max(Number.MAX_SAFE_INTEGER) retiroBancoCentavos!: number;
  /**
   * Spec 053: lo contado por billetes y monedas (`[]` si la caja está vacía); el día siguiente arranca con contado − retiro. Obligatorio. Lleva
   * `@IsOptional()` para que al faltar responda 422 `DESGLOSE_REQUERIDO`, con un mensaje que una pestaña vieja sí muestra, y no 400 `VALIDACION`.
   * Repetir una denominación da 422 `DESGLOSE_INVALIDO`.
   */
  @IsOptional() @IsArray() @ArrayMaxSize(DENOMINACIONES.length) @ValidateNested({ each: true }) @Type(() => PiezasDto)
  contadoDesglose!: PiezasDto[];
  /** Spec 053: obligatorio si hay retiro (422 `DESGLOSE_REQUERIDO`); suma `retiroBancoCentavos`. */
  @IsOptional() @IsArray() @ArrayMaxSize(DENOMINACIONES.length) @ValidateNested({ each: true }) @Type(() => PiezasDto)
  retiroDesglose?: PiezasDto[];
  /** Spec 053: quien recibe el retiro, hasta 80 caracteres. Obligatorio si hay retiro (422 `RETIRO_SIN_RECIBE`). */
  @IsOptional() @IsString() @MaxLength(80) retiroRecibe?: string;
  /** Obligatorias desde 50 centavos de diferencia (422 `OBSERVACIONES_REQUERIDAS`). Hasta 300 caracteres. */
  @IsOptional() @IsString() @MaxLength(300) observaciones?: string;
}

/** Ajuste de saldo del último cierre (D-6): el administrador lo aplica directo; el supervisor crea una solicitud `cierre_ajuste`. */
export class AjusteCierreDto {
  /** El ajuste acumulado del cierre (saldo correcto − saldo calculado), con signo; no un incremento sobre el ajuste anterior. */
  @IsInt() @Min(MIN_CENTAVOS_CON_SIGNO) @Max(Number.MAX_SAFE_INTEGER) ajusteCentavos!: number;
  /**
   * Spec 053: el ajuste acumulado por billetes y monedas; suma `ajusteCentavos` (`[]` para dejarlo en 0). Obligatorio si el cierre tiene
   * `contadoDesglose` (422 `DESGLOSE_REQUERIDO`); si no lo tiene, no se manda (422 `DESGLOSE_NO_APLICA`). Ninguna denominación queda en
   * negativo (422 `AJUSTE_MAYOR_QUE_SALDO`).
   */
  @IsOptional() @IsArray() @ArrayMaxSize(DENOMINACIONES.length) @ValidateNested({ each: true }) @Type(() => PiezasAjusteDto)
  ajusteDesglose?: PiezasAjusteDto[];
  /** Obligatorio (si falta o va vacío, 422 `MOTIVO_REQUERIDO`), hasta 300 caracteres. */
  @IsOptional() @IsString() @MaxLength(300) motivo?: string;
  /**
   * El `cierre.version` que se vio. Si el cierre ya cambió (otro ajuste o una corrección), 409 `CIFRAS_CAMBIARON`: consúltalo otra vez y calcula
   * de nuevo. Si falta, cuenta como 1, el cierre recién hecho. El ajuste no cuenta la corrección (spec 057): es lo que debe haber −
   * (`saldoDesglose` sin el ajuste actual).
   */
  @IsOptional() @IsInt() @Min(1) versionVista?: number;
}

/** Spec 057: un movimiento de ese día que no se anotó en el corte. Es un movimiento, no un acumulado: para deshacerlo se hace otro al revés. */
export class CorreccionDto {
  /** Con signo: negativo si salió de la caja, positivo si entró. */
  @IsInt() @NotEquals(0) @Min(MIN_CENTAVOS_CON_SIGNO) @Max(Number.MAX_SAFE_INTEGER) correccionCentavos!: number;
  /**
   * Las piezas que salieron (negativas) o entraron (positivas); suman `correccionCentavos`. Lleva `@IsOptional()` para que al faltar responda 422
   * `DESGLOSE_REQUERIDO`. Signos mezclados: 422 `DESGLOSE_INVALIDO`.
   */
  @IsOptional() @IsArray() @ArrayMaxSize(DENOMINACIONES.length) @ValidateNested({ each: true }) @Type(() => PiezasAjusteDto)
  desglose!: PiezasAjusteDto[];
}

export class CierreVistoDto {
  @IsUUID() cierreId!: string;
  @IsInt() @Min(1) version!: number;
}

export class GuardarCorreccionDto extends CorreccionDto {
  /** Obligatorio (si falta o va vacío, 422 `MOTIVO_REQUERIDO`), hasta 300 caracteres. */
  @IsOptional() @IsString() @MaxLength(300) motivo!: string;
  /** `version` de la vista previa. */
  @IsInt() @Min(1) versionVista!: number;
  /** `siguienteVista` de la vista previa, también si es nulo. */
  @ValidateIf((o: GuardarCorreccionDto) => o.siguienteVista !== null) @IsDefined() @ValidateNested() @Type(() => CierreVistoDto)
  siguienteVista!: CierreVistoDto | null;
}

export class CorteAntesDto {
  contadoCentavos!: number;
  retiroBancoCentavos!: number;
  saldoAContinuarCentavos!: number;
  saldoDesglose!: PiezasDto[];
}

export class VistaCorteDto {
  antes!: CorteAntesDto;
  despues!: CorteAntesDto;
}

export class VistaSiguienteDto {
  saldoInicialCentavos!: number;
  esperadoCentavos!: number;
  contadoCentavos!: number;
  diferenciaCentavos!: number;
  saldoAContinuarCentavos!: number;
}

export class VistaCorteSiguienteDto {
  fecha!: string;
  antes!: VistaSiguienteDto;
  despues!: VistaSiguienteDto;
}

export class VistaAbiertoDto {
  saldoInicialCentavos!: number;
  esperadoCentavos!: number;
}

export class VistaDiaAbiertoDto {
  fecha!: string;
  antes!: VistaAbiertoDto;
  despues!: VistaAbiertoDto;
}

/** Spec 057: cómo quedarían las cifras. No guarda nada. */
export class VistaCorreccionDto {
  /** Se manda de regreso como `versionVista`. */
  version!: number;
  /** El corte siguiente, si lo hay; se manda de regreso tal cual. */
  siguienteVista!: CierreVistoDto | null;
  este!: VistaCorteDto;
  /** Ahí se detiene el cambio: los demás cortes quedan igual. Nulo si no hay. */
  siguiente!: VistaCorteSiguienteDto | null;
  /** Hoy, si no se ha cerrado y no hay un corte siguiente. */
  diaAbierto!: VistaDiaAbiertoDto | null;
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
  /**
   * `captura`: el primer cierre, cuando el administrador lo capturaba al cerrar (antes de SCRUM-82); `arrastre`: el saldo a continuar del último cierre más los días sin cerrar;
   * `configuracion` (SCRUM-82): sin cierre anterior, la caja inicial de Configuración más los días sin cerrar. Puede ser negativo.
   */
  origen!: 'captura' | 'arrastre' | 'configuracion';
  /** Fecha del cierre del que se arrastra; nula en `captura` y en `configuracion`. */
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
  /** SCRUM-91: lo que metió (+) o quitó (−) el último ajuste; `ajusteSaldoCentavos` es el acumulado. Puede ser 0 si solo cambió unas piezas por otras. */
  @ApiProperty({ description: 'Lo que metió (+) o quitó (−) el último ajuste, no el acumulado; 0 si solo cambió unas piezas por otras. Nulo si se hizo antes de guardarse este dato.' })
  movimientoCentavos!: number | null;
  /** Las piezas de ese movimiento. */
  @ApiProperty({ description: 'Las piezas de ese movimiento, con signo. Nulo en los mismos casos y en un cierre sin desglose.' })
  movimientoDesglose!: PiezasAjusteDto[] | null;
}

/** Spec 057: una corrección ya hecha. */
export class CorreccionAplicadaDto {
  id!: string;
  montoCentavos!: number;
  desglose!: PiezasAjusteDto[];
  motivo!: string;
  corrigio!: PersonaDto;
  en!: string;
}

/** Las cifras de un día cerrado, tal como quedaron (más el ajuste de saldo, que no cambia el snapshot). */
export class CierreDto {
  id!: string;
  fecha!: string;
  contadoCentavos!: number;
  diferenciaCentavos!: number;
  retiroBancoCentavos!: number;
  /** Con `contadoDesglose`, contado − retiro (spec 053); sin él, esperado − retiro (spec 011, D-1). */
  saldoCalculadoCentavos!: number;
  /** 0 si el cierre no tiene ajuste. Nulo solo para el cajero, tenga ajuste o no. */
  @ApiProperty({ description: '0 si el cierre no tiene ajuste. Siempre nulo para el cajero, aunque el cierre tenga ajuste.' })
  ajusteSaldoCentavos!: number | null;
  /** Saldo calculado + ajuste + corrección: el saldo inicial que arrastra el día siguiente. */
  @ApiProperty({ description: 'Saldo calculado + ajuste + corrección. Nulo solo para el cajero, si el corte se corrigió.' })
  saldoAContinuarCentavos!: number | null;
  observaciones!: string | null;
  cerradoPor!: PersonaDto;
  cerradoEn!: string;
  /** Nulo si el cierre no tiene ajuste. También para el cajero, aunque lo tenga. */
  @ApiProperty({ description: 'Nulo si el cierre no tiene ajuste. Siempre nulo para el cajero, aunque el cierre tenga ajuste.' })
  ajuste!: AjusteAplicadoDto | null;
  /** Spec 053: lo contado por billetes y monedas, de mayor a menor; nulo en un cierre sin desglose. */
  contadoDesglose!: PiezasDto[] | null;
  /** Nulo si no hubo retiro o el cierre no tiene desglose. */
  retiroDesglose!: PiezasDto[] | null;
  /** Quien recibió el retiro para corte; nulo en los mismos casos. */
  retiroRecibe!: string | null;
  /** Con signo; nulo si no hay ajuste o el cierre no tiene desglose, y siempre para el cajero. */
  @ApiProperty({ description: 'Con signo; nulo si no hay ajuste o el cierre no tiene desglose. Siempre nulo para el cajero, aunque el cierre tenga ajuste.' })
  ajusteDesglose!: PiezasAjusteDto[] | null;
  /** Lo que quedó en la caja (contado − retiro + ajuste + corrección): suma `saldoAContinuarCentavos`. Nulo en un cierre sin desglose. */
  @ApiProperty({ description: 'Lo que quedó en la caja: suma saldoAContinuarCentavos. Nulo en un cierre sin desglose y, para el cajero, si el corte se corrigió.' })
  saldoDesglose!: PiezasDto[] | null;
  /** Spec 057: cambia con cada ajuste o corrección, de este corte o del anterior. No viene para el cajero. */
  @ApiProperty({ description: 'Cambia con cada ajuste o corrección, de este corte o del anterior. No viene para el cajero.' })
  version?: number;
  /** Spec 057: tiene al menos una corrección, aunque sumen 0. */
  corregido!: boolean;
  /** Suma de las correcciones, con signo; 0 si no hay. No viene para el cajero. */
  @ApiProperty({ description: 'Suma de las correcciones, con signo; 0 si no hay. No viene para el cajero.' })
  correccionCentavos?: number;
  /** Las piezas de esa suma; vacío si ninguna. No viene para el cajero. */
  @ApiProperty({ description: 'Las piezas de esa suma; vacío si ninguna. No viene para el cajero.' })
  correccionDesglose?: PiezasAjusteDto[];
  /** De la más nueva a la más vieja. No viene para el cajero. */
  @ApiProperty({ description: 'De la más nueva a la más vieja. No viene para el cajero.' })
  correcciones?: CorreccionAplicadaDto[];
}

export class MovimientoPosteriorDto {
  /**
   * `ticket_anulado` (desde la spec 043, solo un pago en línea o uno anulado de antes: los demás no cambian el día cerrado), `ticket_cobrado`
   * (cobrado después del cierre) o `gasto_cancelado`.
   */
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

/**
 * Una devolución del día (no se captura en el corte): el reembolso al aprobar una suspensión (spec 019), lo que se devolvió al anular un ticket
 * o el sobrante al cobrar el que lo sustituye (spec 043).
 */
export class ReembolsoDelDiaDto {
  id!: string;
  tipo!: 'suspension' | 'anulacion' | 'sobrante';
  /** Instante en que se aprobó (ISO 8601). */
  en!: string;
  /** Hora local de la privada (HH:mm). */
  hora!: string;
  /** "Suspensión del TAG 10000001", "Suspensión de la casa NOR-A-101", "Anulación del ticket 120" o "Sobrante del ticket 120, al cobrar el 121". */
  concepto!: string;
  /** El titular del TAG o del ticket; nulo en una casa. */
  titularNombre!: string | null;
  /** Quien aprobó; en un `sobrante`, el cajero que lo entregó al cobrar (no lleva autorización). */
  autorizoPor!: PersonaDto;
  /** Solo el efectivo resta del esperado en caja. */
  metodo!: 'efectivo' | 'transferencia';
  montoCentavos!: number;
  /** Folios de los tickets de donde sale el dinero; en una anulación o un sobrante, el del anulado. */
  ticketFolios!: number[];
  /** Spec 043: día en que se cobró el ticket anulado (AAAA-MM-DD); nulo en una suspensión. */
  ticketFecha!: string | null;
}

/** Una devolución como sale en el corte (spec 053): al cajero, sin nombres. */
export class ReembolsoDelCorteDto extends OmitType(ReembolsoDelDiaDto, ['autorizoPor'] as const) {
  /** Quien aprobó; en un `sobrante`, el cajero que lo entregó. Nulo para el cajero (igual que `titularNombre`). */
  autorizoPor!: PersonaDto | null;
}

/** Spec 043: un ticket del día que usó el saldo del anulado al que sustituye; cuenta solo lo que entró. */
export class TicketConSaldoDto {
  folio!: number;
  metodo!: 'efectivo' | 'tarjeta' | 'transferencia' | 'en_linea';
  /** Lo que entró ese día: `totalCentavos` − `saldoCentavos`. Puede ser 0. */
  entroCentavos!: number;
  totalCentavos!: number;
  saldoCentavos!: number;
  sustituyeFolio!: number;
}

/**
 * Spec 043: dinero de un ticket anulado que se quedó en la caja. Sale el día en que se usó o se perdió (24 horas después de autorizar la
 * anulación) y no se suma: ya contó en el corte del día en que se cobró.
 */
export class DineroRetenidoDto {
  folio!: number;
  /** AAAA-MM-DD. */
  cobradoEl!: string;
  cobradoCentavos!: number;
  /** Lo devuelto al anular más el sobrante al cobrar de nuevo. */
  devueltoCentavos!: number;
  /** `cobradoCentavos` − `devueltoCentavos`; siempre más de 0. */
  quedoCentavos!: number;
  /** `usado`: en el ticket `folioNuevo`; `perdido`: nadie lo usó a tiempo. */
  destino!: 'usado' | 'perdido';
  folioNuevo!: number | null;
}

/** Spec 052: el ticket que se anuló con «Anular y cobrar de nuevo». */
export class TicketAnuladoSinAutorizacionDto {
  ticketId!: string;
  folio!: number;
  /** Día local en que se cobró (AAAA-MM-DD). */
  dia!: string;
  totalCentavos!: number;
  metodo!: 'efectivo' | 'tarjeta' | 'transferencia' | 'en_linea';
}

/** Spec 052: el ticket que lo sustituyó, cobrado en la misma operación. */
export class TicketNuevoSinAutorizacionDto {
  ticketId!: string;
  folio!: number;
  totalCentavos!: number;
}

/** Spec 052: una operación de «Anular y cobrar de nuevo» (sin solicitud ni autorización), el día en que se hizo. */
export class AnuladoSinAutorizacionDto {
  /** Instante en que se hizo (ISO 8601). */
  en!: string;
  /** Hora local de la privada (HH:mm). */
  hora!: string;
  /** Quien anuló y cobró. */
  usuario!: PersonaDto;
  motivo!: string;
  anulado!: TicketAnuladoSinAutorizacionDto;
  nuevo!: TicketNuevoSinAutorizacionDto;
  /** `nuevo.totalCentavos` − `anulado.totalCentavos`: positiva, se cobró lo que faltaba; negativa, se devolvió lo que sobraba; 0, nada. */
  diferenciaCentavos!: number;
  /** Con diferencia positiva, cómo se cobró (el método del ticket nuevo); negativa, cómo se devolvió (efectivo o transferencia); 0, nulo. */
  diferenciaMetodo!: 'efectivo' | 'tarjeta' | 'transferencia' | null;
}

/** Spec 052: veces, lo devuelto y lo cobrado de «Anular y cobrar de nuevo» (por separado, sin neto). */
export class SumaSinAutorizacionDto {
  veces!: number;
  /** Suma de las diferencias negativas, en positivo: lo que salió. */
  devueltoCentavos!: number;
  /** Suma de las diferencias positivas: lo que entró. */
  cobradoCentavos!: number;
}

export class TotalUsuarioSinAutorizacionDto extends SumaSinAutorizacionDto {
  usuario!: PersonaDto;
}

/**
 * Spec 052: «Anulados y cobrados de nuevo sin autorización» del día (en vivo, también en un día cerrado). Informativo: el dinero ya está en sus
 * secciones (el cobro nuevo en los tickets del día y lo devuelto en `reembolsos`, tipo `sobrante`). Sin filas, la sección no se muestra.
 */
export class AnuladosSinAutorizacionDto {
  /** Por hora. */
  filas!: AnuladoSinAutorizacionDto[];
  /** Por nombre del usuario. */
  porUsuario!: TotalUsuarioSinAutorizacionDto[];
  /** La fila Total de `porUsuario`. */
  total!: SumaSinAutorizacionDto;
}

/** Al cajero solo le llega `cierreFecha` (spec 053, D6). */
export class AjustePendienteDto {
  /** No viene para el cajero. */
  @ApiProperty({ description: 'No viene para el cajero.' })
  solicitudId?: string;
  /** No viene para el cajero. */
  @ApiProperty({ description: 'No viene para el cajero.' })
  cierreId?: string;
  @ApiProperty({ description: 'El cierre cuyo ajuste espera autorización (AAAA-MM-DD). Es lo único de esta sección que recibe el cajero.' })
  cierreFecha!: string;
  /** El ajuste acumulado que quedaría al autorizarlo. No viene para el cajero. */
  @ApiProperty({ description: 'El ajuste acumulado que quedaría al autorizarlo. No viene para el cajero.' })
  ajusteCentavos?: number;
  /** Spec 053: ese ajuste por billetes y monedas; solo si el cierre tiene desglose. No viene para el cajero. */
  @ApiProperty({ description: 'El ajuste por billetes y monedas; solo si el cierre tiene desglose. No viene para el cajero.' })
  ajusteDesglose?: PiezasAjusteDto[];
  /** SCRUM-91: lo que mete (+) o quita (−) esta solicitud; `ajusteCentavos` es el acumulado. */
  @ApiProperty({ description: 'Lo que mete (+) o quita (−) esta solicitud, no el acumulado; 0 si solo cambia unas piezas por otras. Nulo si se pidió antes de guardarse este dato. No viene para el cajero.' })
  movimientoCentavos?: number | null;
  /** Las piezas de ese movimiento. */
  @ApiProperty({ description: 'Las piezas de ese movimiento, con signo. Nulo en los mismos casos y en un cierre sin desglose. No viene para el cajero.' })
  movimientoDesglose?: PiezasAjusteDto[] | null;
}

/** Spec 057: las cifras sin las correcciones de este corte ni la del anterior (el ajuste sí cuenta). */
export class OriginalDto {
  saldoInicialCentavos!: number;
  diferenciaCentavos!: number;
  saldoAContinuarCentavos!: number;
}

/** Spec 057: el saldo inicial cambió porque se corrigió el corte anterior. */
export class SaldoInicialCorregidoDto {
  /** Con signo. No viene para el cajero. */
  @ApiProperty({ description: 'Con signo. No viene para el cajero.' })
  montoCentavos?: number;
  /** El corte que se corrigió (AAAA-MM-DD). */
  cierreFecha!: string;
}

/** Spec 057: si un administrador puede corregir este corte; si no, por qué. */
export class CorregibleDto {
  puede!: boolean;
  motivo!: 'sin_desglose' | 'siguiente_sin_desglose' | 'ajuste_pendiente' | null;
}

/** `GET /cierres/dia` (API-1): el corte de un día, en vivo si está abierto o del snapshot si está cerrado. */
export class CierreDiaDto {
  fecha!: string;
  /** Hoy en la zona de la privada (el máximo que se puede consultar o cerrar). */
  hoy!: string;
  /**
   * `abierto`: se puede cerrar; `cerrado`: tiene su cierre; `fueraDeOrden`: no tiene cierre y ya hay uno posterior (o es anterior al
   * primer cierre o, sin cierres, al día en que se configuró la caja): solo lectura, no se cierra.
   */
  estado!: 'abierto' | 'cerrado' | 'fueraDeOrden';
  /** SCRUM-82: la privada tiene al menos un corte o su caja inicial en Configuración. Si no, no se cierra ni sale efectivo (422 `CAJA_SIN_CONFIGURAR`). */
  @ApiProperty({ description: 'La privada tiene al menos un corte o su caja inicial en Configuración. Si no, no se cierra ni sale efectivo (422 `CAJA_SIN_CONFIGURAR`).' })
  cajaConfigurada!: boolean;
  /** Nulo si la caja no está configurada o si el día es anterior al primer cierre y a la caja inicial. En un día cerrado, el del snapshot con `centavos` ya corregido (spec 057); al cajero, el de cuando se cerró. */
  saldoInicial!: SaldoInicialDto | null;
  efectivoCobradoCentavos!: number;
  gastosEfectivoCentavos!: number;
  /** Reembolsos (spec 019) y devoluciones de tickets anulados (spec 043) en efectivo del día (del cierre si está cerrado). */
  reembolsosEfectivoCentavos!: number;
  /** Todo el dinero que salió en el día (efectivo y transferencia), por hora: reembolsos (spec 019) y devoluciones de tickets anulados (spec 043). */
  reembolsos!: ReembolsoDelCorteDto[];
  /**
   * Saldo inicial + efectivo − gastos − reembolsos en efectivo; nulo si no hay saldo inicial. Es el que se manda como `esperadoCentavos`
   * al cerrar.
   */
  esperadoCentavos!: number | null;
  /** Tickets del día que cobraron algo en efectivo (del snapshot si está cerrado); también los anulados que conservan su cobro (spec 043). */
  ticketsEfectivo!: number;
  /** Spec 043: los que usaron el saldo de un ticket anulado y cuentan solo lo que entró; vacío si no hay. */
  ticketsConSaldo!: TicketConSaldoDto[];
  /** Spec 043: informativo, no entra en ninguna suma; vacío si no hay y para el cajero. */
  dineroRetenido!: DineroRetenidoDto[];
  /** Spec 052: «Anulados y cobrados de nuevo sin autorización» del día; informativo. */
  anuladosSinAutorizacion!: AnuladosSinAutorizacionDto;
  gastosRegistrados!: number;
  /** Gastos del día cancelados (en un día cerrado, sin los que salen como movimiento posterior). */
  gastosCancelados!: number;
  /** Nulo si el día no está cerrado. */
  cierre!: CierreDto | null;
  /** Solo en un día cerrado; vacío si no hay. */
  movimientosPosteriores!: MovimientoPosteriorDto[];
  efectoPosteriorCentavos!: number;
  /**
   * Sin desglose: saldo calculado + efecto de los movimientos posteriores. Con desglose (spec 053) es `cierre.saldoAContinuarCentavos`: el
   * saldo sale de lo contado y no se sugiere otro. Nulo si el día no está cerrado y, para el cajero, si el corte se corrigió.
   */
  @ApiProperty({ description: 'Sin desglose, saldo calculado + efecto de los movimientos posteriores; con desglose, el saldo a continuar. Nulo si el día no está cerrado y, para el cajero, si el corte se corrigió.' })
  saldoConMovimientosCentavos!: number | null;
  /**
   * Spec 053: al cerrar un día atrasado, el neto de efectivo (cobros − gastos − devoluciones) de los días posteriores, hasta hoy; ese dinero ya
   * está en la caja y no es del día que se cierra. Negativo si salió más de lo que entró; 0 si es hoy. Nulo si el día no se puede cerrar (`cerrado`, `fueraDeOrden`) y para el cajero.
   */
  @ApiProperty({ description: 'Neto de efectivo (cobros − gastos − devoluciones) de los días posteriores al que se cierra, hasta hoy. Negativo si salió más de lo que entró; 0 si es hoy. Nulo si el día no se puede cerrar y siempre para el cajero.' })
  efectivoPosteriorCentavos!: number | null;
  /** El ajuste por autorizar que afecta este día: el de su cierre, o (día abierto) el del último cierre, que impide cerrar. */
  ajustePendiente!: AjustePendienteDto | null;
  /** El día cerrado es el último cierre de la privada (solo ese se ajusta). */
  esUltimoCierre!: boolean;
  /** Fecha del último cierre de la privada; nula si no hay cierres. */
  ultimoCierreFecha!: string | null;
  /** Fecha del primer cierre de la privada; nula si no hay cierres. */
  primerCierreFecha!: string | null;
  /** Spec 057: nulo si el día no está cerrado, no se ha corregido y no cambió por corregir el anterior. No viene para el cajero. */
  @ApiProperty({ description: 'Las cifras sin las correcciones; nulo si no hubo. No viene para el cajero.' })
  original?: OriginalDto | null;
  /** Spec 057: nulo si el saldo inicial es con el que se cerró. */
  saldoInicialCorregido!: SaldoInicialCorregidoDto | null;
  /** Spec 057: solo para el administrador, en un día cerrado. */
  @ApiProperty({ description: 'Solo viene para el administrador, en un día cerrado.' })
  corregible?: CorregibleDto;
}
