import { Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, ValidateIf, ValidateNested,
} from 'class-validator';
import { METODOS_CAJA } from '../../core/metodos-pago';
import type { Metodo, MetodoCaja } from '../../core/tipos';
import { PersonaDto } from '../solicitudes/solicitudes.dto';
import { AdeudoPrevioDto, CrearTitularDto, TagNuevoDto, VehiculoNuevoDto, VersionFiscalDto } from '../titulares/titulares.dto';

export type EsquemaDto = 'mensual' | 'anual' | 'ciclo';
/** La caja cobra con `METODOS_CAJA`: `en_linea` es solo de la pasarela (spec 020 F2), así que aquí es 400. */
export type MetodoDto = MetodoCaja;

export class AltaDto {
  /** Titular nuevo (si no, el borrador trae `titularId`). Sus TAGs van en `tags`. */
  @IsOptional() @ValidateNested() @Type(() => CrearTitularDto) titular?: CrearTitularDto;
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => VehiculoNuevoDto) vehiculos?: VehiculoNuevoDto[];
  @IsArray() @ValidateNested({ each: true }) @Type(() => TagNuevoDto) tags!: TagNuevoDto[];
}

/**
 * Reanudar al cobrar (spec 036): el renglón que paga un TAG suspendido (o la cuota de una casa suspendida) lo reactiva al confirmar el
 * ticket; nada se guarda antes. `motivo` es obligatorio (422 `MOTIVO_REQUERIDO` si viene vacío, hasta 300). En `renglones` solo con
 * `tagId` (con `tagIndiceAlta`, 400 `VALIDACION`); en una anualidad con meses vencidos basta en uno de sus dos renglones. El pago en
 * línea nunca reactiva (400 `VALIDACION`). Errores: 409 `YA_REANUDADO` (otra caja ya lo reactivó), 409 `MESES_CAMBIARON`,
 * 422 `REANUDAR_EN_CERO` (el descuento deja en $0 el mes que lo reactiva; `detalles.maximoCentavos`) y 422 `REANUDAR_SIN_MES` (el
 * ticket no paga hasta el periodo en curso; `detalles.periodo`).
 */
export class ReanudarDto {
  @IsString() @MaxLength(300) motivo!: string;
}

export class RenglonBorradorDto {
  /** Un TAG que ya existe, o... */
  @IsOptional() @IsUUID() tagId?: string;
  /** ...un TAG de `alta.tags`, por su posición. */
  @IsOptional() @IsInt() @Min(0) tagIndiceAlta?: number;
  @IsIn(['mensual', 'anual', 'ciclo']) esquema!: EsquemaDto;
  /** Mensual: cuántos meses. Con anualidad, los meses vencidos que van antes (REQ-59). */
  @IsOptional() @IsInt() @Min(1) @Max(60) meses?: number;
  /**
   * Primer mes que se cobra (AAAA-MM), en `mensual` y `anual`. En la vista previa es opcional (por omisión, el siguiente al pagado hasta o el
   * periodo en curso). Al crear el ticket (`POST /tickets`, caja) es obligatoria en un TAG existente: sin ella, 422 `DESDE_REQUERIDO`
   * («Recarga la página para cobrar.»); y debe ser el mes que toca (el siguiente al pagado hasta o el periodo en curso; en la anualidad,
   * donde empieza la anualidad, después de las mensualidades vencidas): si no, 409 `MESES_CAMBIARON` (otra caja ya cobró o cambió el
   * periodo) y no queda ticket. En un TAG nuevo del alta (`tagIndiceAlta`) es opcional y, si viene, se compara igual. No aplica al
   * ciclo escolar (lo protege `VIGENCIA_INVALIDA`) ni al pago en línea.
   */
  @IsOptional() @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, { message: 'AAAA-MM' }) desde?: string;
  /** Ciclo: "Vigente hasta" (AAAA-MM-DD), obligatoria (REQ-96). */
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'AAAA-MM-DD' }) vigenteHasta?: string;
  @IsOptional() @IsUUID() cicloId?: string;
  /** Spec 036: este renglón reactiva el TAG suspendido al confirmar el ticket (solo con `tagId`). Su `desde` es el que muestra la propuesta con `reanuda`. */
  @IsOptional() @ValidateNested() @Type(() => ReanudarDto) reanudar?: ReanudarDto;
}

export class ReposicionDto {
  @IsUUID() tagAnteriorId!: string;
  @IsString() numeroNuevo!: string;
  /**
   * Spec 042: solo cuenta en quien no paga mensualidad (visita, personal especial): su reposición va en $0 salvo que aquí venga `true` (sustituye al
   * AC-81 de la 003). En $0, la de un personal especial solo la hacen supervisor y administrador (403 `SIN_PERMISO`). A los demás siempre se les
   * cobra, venga lo que venga.
   */
  @IsOptional() @IsBoolean() cobrar?: boolean;
}

export class ExtrasDto {
  /**
   * Cuántos TAGs nuevos se cobran. A un titular existente, tantos como `alta.tags` (si no, 400 `TAG_NUEVO_SIN_NUMERO`). Spec 042: a quien no paga
   * mensualidad, de 0 a `alta.tags.length`; los demás se le entregan en $0.
   */
  @IsOptional() @IsInt() @Min(0) @Max(50) nuevoTag?: number;
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => ReposicionDto) reposicion?: ReposicionDto[];
  /** Porta TAG suelto (o de una reposición): siempre se cobra, también con la promo `porta_tag_gratis` vigente. */
  @IsOptional() @IsInt() @Min(0) @Max(50) portaTag?: number;
  /**
   * Spec 033: porta TAG que acompaña a los TAGs nuevos del alta (uno por TAG, a lo más `alta.tags.length`; si se pasa, 400 `VALIDACION`
   * en `extras.portaTagNuevo`, en la vista previa y en el ticket, con la promo vigente o no). Con la promo `porta_tag_gratis` vigente
   * (la decide la API, no el cliente) sale en $0; sin ella se cobra a precio normal, junto con `portaTag` en un solo renglón.
   * Opcional: la web anterior solo manda `portaTag`.
   */
  @IsOptional() @IsInt() @Min(0) @Max(50) portaTagNuevo?: number;
}

export class DescuentoTagDto {
  /** Un TAG que ya existe, o... */
  @IsOptional() @IsUUID() tagId?: string;
  /** ...un TAG de `alta.tags`, por su posición. */
  @IsOptional() @IsInt() @Min(0) tagIndiceAlta?: number;
  @IsInt() @Min(1) montoCentavos!: number;
}

/**
 * Descuento libre en pesos (spec 006): `total` con `montoCentavos`, o `tags` con un monto por TAG que paga mensualidad,
 * anualidad o ciclo en este ticket. La justificación es obligatoria (422 MOTIVO_REQUERIDO); pasarse del tope es
 * 422 DESCUENTO_EXCEDE con `detalles.maximoCentavos`. El cobro crea una solicitud `descuento_libre` pendiente.
 * Cuando el error es de un TAG, `detalles` trae `tagId` si es un TAG existente, o `tagIndiceAlta` (su posición en
 * `alta.tags`) si es uno del alta; nunca una referencia interna. Un `tagIndiceAlta` fuera de `alta.tags` es 400 VALIDACION.
 */
export class DescuentoBorradorDto {
  @IsIn(['total', 'tags']) alcance!: 'total' | 'tags';
  /** Solo con `alcance: total`. */
  @ValidateIf((o: DescuentoBorradorDto) => o.alcance === 'total') @IsInt() @Min(1) montoCentavos?: number;
  /** Solo con `alcance: tags`. */
  @ValidateIf((o: DescuentoBorradorDto) => o.alcance === 'tags') @IsArray() @ArrayMinSize(1) @ArrayMaxSize(50) @ValidateNested({ each: true }) @Type(() => DescuentoTagDto) tags?: DescuentoTagDto[];
  @IsOptional() @IsString() @MaxLength(300) motivo?: string;
}

export class AjusteDto {
  @IsInt() @Min(0) montoCentavos!: number;
  @IsOptional() @IsString() @MaxLength(200) motivo?: string;
}

/**
 * Cuota de la casa del titular (spec 008, R-4): solo en una privada por casa y con un residente con casa; si no, 422
 * CUOTA_CASA_NO_APLICA. La casa es la del titular (`titularId` o `alta.titular.unidadId`).
 */
export class CuotaCasaBorradorDto {
  @IsInt() @Min(1) @Max(60) meses!: number;
  /**
   * Primer mes (AAAA-MM). En la vista previa es opcional (por omisión, el siguiente al pagado por la casa o el periodo en curso). Al crear
   * el ticket es obligatorio (422 `DESDE_REQUERIDO`) y debe ser ese mes (409 `MESES_CAMBIARON`), igual que en `renglones[].desde`.
   */
  @IsOptional() @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, { message: 'AAAA-MM' }) desde?: string;
  /** Spec 036: la cuota reactiva la casa suspendida (y con ella sus TAGs cubiertos) al confirmar el ticket. */
  @IsOptional() @ValidateNested() @Type(() => ReanudarDto) reanudar?: ReanudarDto;
}

export class BorradorDto {
  @IsOptional() @IsUUID() titularId?: string;
  @IsOptional() @ValidateNested() @Type(() => AltaDto) alta?: AltaDto;
  @IsArray() @ValidateNested({ each: true }) @Type(() => RenglonBorradorDto) renglones!: RenglonBorradorDto[];
  /** Spec 008: la cuota de la casa (cobro por casa). Los TAGs que cubre no llevan renglón (422 TAG_CUBIERTO_POR_CASA). */
  @IsOptional() @ValidateNested() @Type(() => CuotaCasaBorradorDto) cuotaCasa?: CuotaCasaBorradorDto;
  @IsOptional() @ValidateNested() @Type(() => ExtrasDto) extras?: ExtrasDto;
  @IsOptional() @ValidateNested() @Type(() => DescuentoBorradorDto) descuento?: DescuentoBorradorDto;
  @IsOptional() @ValidateNested() @Type(() => AjusteDto) ajuste?: AjusteDto;
  @IsIn([...METODOS_CAJA]) metodo!: MetodoDto;
  @IsOptional() @IsString() @MaxLength(100) referencia?: string;
  @IsOptional() @IsString() @MaxLength(300) observaciones?: string;
  /**
   * Spec 044: con `true` se suma el IVA de la privada sobre todo lo cobrado y el ticket pide su factura con los datos del titular (los guardados, o los
   * de `alta.titular.datosFiscales`). Igual en la vista previa y en el ticket, 422: `FACTURA_NO_DISPONIBLE` (no es residente ni proveedor),
   * `DATOS_FISCALES_REQUERIDOS` (faltan o están incompletos; `campos` dice cuáles) o `IVA_SIN_CONFIGURAR` (la tasa es 0).
   */
  @IsOptional() @IsBoolean() requiereFactura?: boolean;
  /**
   * Spec 040: el ticket anulado, del mismo titular, al que sustituye este cobro. Solo liga los dos tickets: no cambia montos ni corte. Se
   * valida igual en la vista previa y en el ticket. Un anulado admite un solo sustituto (409 `TICKET_YA_SUSTITUIDO`; `detalles.sustituidoPor` dice cuál, salvo que
   * otra caja lo haya cobrado en ese mismo instante); si ese sustituto también se anuló, se manda el id del sustituto.
   * Con la liga se puede volver a usar el número de `TicketDetalleDto.tagsReutilizables`, como TAG nuevo o como reposición (spec 041).
   */
  @IsOptional() @IsUUID() sustituyeTicketId?: string;
  /**
   * Spec 043: cómo se devuelve lo que sobra si este ticket cuesta menos que el saldo del anulado al que sustituye. Obligatorio al crear el
   * ticket en ese caso (422 `METODO_REQUERIDO`); en los demás se ignora. Con la caja de hoy cerrada, 409 `DIA_CERRADO`; en
   * efectivo y sin dinero suficiente en la caja, 422 `EFECTIVO_INSUFICIENTE` (o `CAJA_SIN_CONFIGURAR`) (SCRUM-79).
   */
  @IsOptional() @IsIn(['efectivo', 'transferencia']) devolucionMetodo?: 'efectivo' | 'transferencia';
  /**
   * Spec 052, «Anular y cobrar de nuevo»: el ticket VIGENTE, del mismo titular, que este cobro anula y sustituye en la misma operación, sin solicitud ni
   * autorización (permiso `ticket.anularYCobrar`). Excluyente con `sustituyeTicketId` (400 `VALIDACION`). Su total completo es el saldo a favor
   * (`saldoAFavorCentavos`): si el cobro nuevo cuesta menos, lo que sobra se devuelve con `devolucionMetodo` (efectivo o transferencia, también si se
   * pagó con tarjeta o en línea: nunca por Openpay); si cuesta más, se cobra la diferencia con `metodo`. En la vista previa se calcula como si ya
   * estuviera anulado, sin escribir nada. Si algo falla, no se anula nada. Errores, también en la vista previa: 404 `NO_ENCONTRADO`, 422
   * `TITULARES_DISTINTOS`, 422 `TICKET_NO_ANULABLE` (no está vigente), 409 `TICKET_YA_SUSTITUIDO` (otra caja ya lo anuló y cobró de nuevo:
   * `detalles.sustituidoPor`), 422 `ANULACION_FUERA_DE_PLAZO` (48 horas desde que se emitió, también en línea), 409 `SOLICITUD_PENDIENTE` (tiene una
   * anulación por autorizar), 409 `PAGO_EN_LINEA_RETENIDO` (su pago en línea no está aplicado o tiene un contracargo), 409 `TICKET_CON_REEMBOLSO`,
   * 409 `ANULAR_POSTERIOR_PRIMERO`, 409 `ANULAR_DESDE_LA_CASA`, 409 `ANULAR_CUOTA_FUERA_DE_MODALIDAD`, 403 `SIN_PERMISO`.
   */
  @IsOptional() @IsUUID() anulaTicketId?: string;
  /** Spec 052: por qué se anula. Obligatorio al crear el ticket con `anulaTicketId` (422 `MOTIVO_REQUERIDO`); la vista previa no lo pide. Sin `anulaTicketId`, 400. */
  @IsOptional() @IsString() @MaxLength(300) motivoAnulacion?: string;
}

/**
 * Un borrador con otro método que el de la caja: `en_linea` lo pone solo el servidor (el Pagar del portal y la confirmación del pago,
 * spec 020 F2), nunca un DTO de la caja.
 */
export type BorradorCon<M extends Metodo> = Omit<BorradorDto, 'metodo'> & { metodo: M };
/** Lo que el núcleo del cobro acepta: el borrador de la caja o el del pago en línea (spec 020 F2). */
export type BorradorACobrar = BorradorCon<Metodo>;

/**
 * Errores propios de crear el ticket en la caja (spec 036, T1), además de los de siempre: 422 `DESDE_REQUERIDO` (falta `desde` en una
 * mensualidad, anualidad o cuota de la casa; `campos` lista cuáles), 409 `MESES_CAMBIARON` (`desde` no es el mes que toca; `detalles`
 * trae `esperado`, `recibido` y `tagId`, `tagIndiceAlta` o `unidadId`) y 409 `TOTAL_CAMBIO`. Con la misma `Idempotency-Key` de un
 * ticket ya creado se devuelve ese ticket, aunque los meses ya hayan cambiado. Con `sustituyeTicketId` (spec 040), además y también en la vista previa: 404
 * `NO_ENCONTRADO`, 400 `VALIDACION` (con `alta.titular`), 422 `TITULARES_DISTINTOS`, 422 `TICKET_NO_SUSTITUIBLE`, 409 `TICKET_YA_SUSTITUIDO`
 * y 422 `SUSTITUCION_FUERA_DE_PLAZO` (más de 24 horas desde que se autorizó la anulación, spec 052; `detalles.hasta`). Con un TAG o una casa cuyo ticket
 * tiene una anulación por autorizar: 409 `ANULACION_PENDIENTE` (spec 043), también en la vista previa.
 */
export class CrearTicketDto extends BorradorDto {
  /** El total que vio el cajero; si el servidor calcula otro, 409 TOTAL_CAMBIO con la vista previa nueva. 0 solo en una entrega sin cobro (spec 042). */
  @IsInt() @Min(0) totalEsperadoCentavos!: number;
}

export class RenglonVistaDto {
  tipo!: 'mensual' | 'anual' | 'ciclo' | 'cuota_unidad' | 'nuevo_tag' | 'reposicion' | 'porta_tag';
  tagId!: string | null;
  numero!: string | null;
  /** Vista previa: el TAG nuevo o la reposición todavía no tiene número válido (`numero` va null). En `nuevo_tag`: algún TAG nuevo del ticket sin número. Siempre false en un ticket real. */
  sinNumero!: boolean;
  desdeMes!: string | null;
  hastaMes!: string | null;
  mesesCubiertos!: number | null;
  mesesCobrados!: number | null;
  /** Spec 024: meses de regalo del renglón (cubiertos − cobrados en `anual`; 0 en los demás). La caja muestra "Promo: 1 mes de regalo". */
  mesesRegalo!: number;
  /**
   * Spec 033: piezas de porta TAG regaladas por el renglón (`piezasDeRegalo`: `porta_tag` con precio de tarifa > 0 e importe 0); 0 en los
   * demás. Sale del renglón guardado, no de la promo de hoy.
   */
  cantidadRegalo!: number;
  vigenteHasta!: string | null;
  cantidad!: number;
  precioUnitarioCentavos!: number;
  importeCentavos!: number;
  /** Solo en `cuota_unidad` (spec 008): la casa que paga (`tagId` y `numero` van null). */
  unidadId?: string;
  /** Solo en `cuota_unidad`: la clave de la casa (`UNO-B-204`). */
  unidadClave?: string;
  /** Solo en `cuota_unidad`: lo pagado por la casa antes de este renglón (AAAA-MM; nulo si nunca había pagado). */
  pagadoHastaAnterior?: string | null;
}

/** Spec 042: un ticket a quien no paga mensualidad. Lo decide el servidor y queda congelado en el ticket. */
export class EntregaDto {
  tipo!: 'personal_especial' | 'visita_programada';
  /** «Personal especial, sin cobro» con total $0; «Personal especial, sin mensualidad» si algo se cobra. Igual para «Visita programada, …». */
  leyenda!: string;
  /** Si el ticket entrega un TAG (nuevo o de reposición); `false` si solo se le vendió otra cosa, como un porta TAG. */
  deTag!: boolean;
}

/**
 * Spec 036: un TAG o una casa que este cobro reactiva. `desde` es S0, el periodo (AAAA-MM) en que se suspendió; `pagadoHasta` el que
 * tenía suspendido (AAAA-MM; nulo si nunca había pagado), antes de recalcularlo al reanudar; `adeudoPrevio` lo que debía al suspenderse y el
 * ticket incluye (nulo si estaba al corriente). El pagado hasta con que se cobra está en `pagadoHastaAnterior`.
 */
export class ReanudaDto {
  desde!: string;
  pagadoHasta!: string | null;
  adeudoPrevio!: AdeudoPrevioDto | null;
}

export class VehiculoCubiertoDto {
  id!: string;
  descripcion!: string;
  placas!: string | null;
}

/** Un TAG que cubre la cuota de la casa (spec 008); puede ser de otro residente de la misma casa. */
export class TagCubiertoDto {
  tagId!: string;
  numero!: string;
  titularId!: string;
  /** Nombre de su titular. */
  titular!: string;
  vehiculo!: VehiculoCubiertoDto | null;
}

/**
 * La casa del titular en una privada por casa (spec 008) y cómo queda con este ticket; sus TAGs cubiertos toman su pagado hasta.
 * Sin cuota en el ticket, `estadoNuevo`/`pagadoHastaNuevo` repiten los actuales. `pagadoHastaAnterior` nulo = la casa nunca ha pagado.
 */
export class CasaResultadoDto {
  unidadId!: string;
  clave!: string;
  estadoActual!: string;
  estadoNuevo!: string;
  /**
   * Spec 017 (D-3): etiqueta de SUSPENDER (`SUSPENDIDO` en el primer corte sin pagar, `MOROSO` desde el segundo); nulo en otro estado.
   * La etiqueta "Moroso" de la web es cualquier SUSPENDER (desde el primer corte); este `MOROSO` es solo 2 cortes o más.
   */
  suspensionActual!: 'SUSPENDIDO' | 'MOROSO' | null;
  suspensionNueva!: 'SUSPENDIDO' | 'MOROSO' | null;
  pagadoHastaAnterior!: string | null;
  pagadoHastaNuevo!: string | null;
  /** Spec 036: la reactivación que lleva este cobro; nulo si la casa no estaba suspendida o el ticket no la reactiva. */
  reanuda!: ReanudaDto | null;
  /** Los TAGs que hoy cubre la casa (de todos sus residentes); solo informativo. */
  tagsCubiertos!: TagCubiertoDto[];
}

export class TagResultadoDto {
  tagId!: string | null;
  /** null mientras el TAG nuevo no tiene número válido (solo vista previa). */
  numero!: string | null;
  sinNumero!: boolean;
  estadoActual!: string;
  estadoNuevo!: string;
  /**
   * Spec 017 (D-3): etiqueta de SUSPENDER (`SUSPENDIDO` en el primer corte sin pagar, `MOROSO` desde el segundo); nulo en otro estado.
   * La etiqueta "Moroso" de la web es cualquier SUSPENDER (desde el primer corte); este `MOROSO` es solo 2 cortes o más.
   */
  suspensionActual!: 'SUSPENDIDO' | 'MOROSO' | null;
  suspensionNueva!: 'SUSPENDIDO' | 'MOROSO' | null;
  pagadoHastaAnterior!: string | null;
  pagadoHastaNuevo!: string;
  /** Spec 036: la reactivación que lleva este cobro; nulo si el TAG no estaba suspendido o el ticket no lo reactiva. Con ella, `estadoActual` y `pagadoHastaAnterior` son los recalculados (como si no estuviera suspendido). */
  reanuda!: ReanudaDto | null;
}

export class VistaPreviaDto {
  renglones!: RenglonVistaDto[];
  tags!: TagResultadoDto[];
  /** Vista previa: solo si la casa del titular paga por él (privada por casa, residente con casa). Ticket: solo si lleva cuota de la casa (spec 008). */
  casa?: CasaResultadoDto;
  subtotalCentavos!: number;
  ajusteCentavos!: number;
  descuentoCentavos!: number;
  extrasCentavos!: number;
  totalSinIvaCentavos!: number;
  ivaBp!: number;
  ivaCentavos!: number;
  totalCentavos!: number;
  /**
   * Spec 033: solo en la vista previa (y en la vista nueva del 409 `TOTAL_CAMBIO`), no en el ticket: si el porta TAG gratis aplica hoy
   * con el `metodo` de este borrador (la promo acepta solo los métodos que marcó el administrador). Corrige a la caja cuando su
   * configuración quedó vieja o cambió el método (la cajera no lee `GET /promos`).
   */
  portaTagGratis?: boolean;
  /** Spec 042: solo si el titular no paga mensualidad (visita programada, o personal especial con precio $0); también en el ticket ya emitido. */
  entrega?: EntregaDto;
  /**
   * Spec 043: solo con `sustituyeTicketId` (y en el ticket que sustituye a otro). Lo que no se devolvió al anular el ticket sustituido; en este cobro
   * se usa todo lo que alcance. 0 si se devolvió completo o si se anuló antes de la 043 o en línea.
   */
  saldoAFavorCentavos?: number;
  /** Spec 043: la parte del total que paga ese saldo: el menor entre los dos. */
  saldoAplicadoCentavos?: number;
  /** Spec 043: lo que se cobra con `metodo`: `totalCentavos` − `saldoAplicadoCentavos`. Con 0 no se cobra nada y `metodo` no cuenta dinero. */
  porCobrarCentavos?: number;
  /** Spec 043: lo que sobra del saldo y se devuelve en este cobro, sin otra autorización. */
  porDevolverCentavos?: number;
  /** Spec 043: solo en la vista previa: hasta cuándo se puede usar el saldo (ISO 8601); nulo si no vence (pago en línea). */
  saldoVenceEn?: string | null;
}

/** Un TAG que este ticket dio de alta (003/REQ-24, REQ-26): ya queda activo. */
export class TagCreadoDto {
  tagId!: string;
  numero!: string;
  origen!: 'nuevo' | 'reposicion';
  /** El TAG que repuso (solo en `reposicion`); queda CANCELADO. */
  reemplazaA!: { tagId: string; numero: string } | null;
  /** Mes hasta el que queda pagado, `AAAA-MM`. */
  pagadoHasta!: string | null;
}

export class DescuentoTagTicketDto {
  tagId!: string;
  numero!: string;
  montoCentavos!: number;
}

/** Descuento libre de un ticket (spec 006): alcance, justificación y, por TAG, el monto. Nulo sin descuento libre (también en los de catálogo). */
export class DescuentoTicketDto {
  alcance!: 'total' | 'tags';
  motivo!: string;
  /** Vacío con `alcance: total`. */
  tags!: DescuentoTagTicketDto[];
}

/** Spec 044: la factura que pidió el ticket. */
export class FacturaTicketDto {
  id!: string;
  /** `por_cancelar`: se anuló el ticket con la factura ya hecha y falta cancelarla ante el SAT. */
  estado!: 'pendiente' | 'hecha' | 'rechazada' | 'cancelada' | 'por_cancelar';
  /** SCRUM-85: pendiente, los vigentes del titular; ya atendida, los que se usaron. Nulo si no hay: faltan datos. */
  datosFiscales!: VersionFiscalDto | null;
  /** SCRUM-85: esos datos no son los del momento del cobro (los que imprime el ticket). */
  cambiaronDespuesDelCobro!: boolean;
  /** Con la factura hecha. */
  folioFiscal!: string | null;
  /** Por qué se rechazó. */
  motivo!: string | null;
}

export class TicketCreadoDto extends VistaPreviaDto {
  id!: string;
  folio!: number;
  estado!: string;
  requiereFactura!: boolean;
  /** Spec 044: la factura que pidió este ticket; nula si no pidió. */
  factura!: FacturaTicketDto | null;
  tagsCreados!: TagCreadoDto[];
  descuento!: DescuentoTicketDto | null;
  /** La solicitud `descuento_libre` que creó el cobro con descuento (spec 006; pendiente, y aprobada en el cobro de un administrador, 035); nula sin descuento. */
  solicitudDescuentoId!: string | null;
  /**
   * Spec 035: el estado de esa solicitud. `aprobada` en el cobro de un administrador (nace aprobada); `pendiente` en los demás roles (y
   * `rechazada` si luego la rechazan, al releer un ticket); nulo sin descuento.
   */
  solicitudDescuentoEstado!: 'pendiente' | 'aprobada' | 'rechazada' | null;
}

export class PropuestaRenglonDto {
  tagId!: string;
  numero!: string;
  estadoActual!: string;
  /**
   * Spec 017 (D-3): etiqueta de SUSPENDER (`SUSPENDIDO` en el primer corte sin pagar, `MOROSO` desde el segundo); nulo en otro estado.
   * La etiqueta "Moroso" de la web es cualquier SUSPENDER (desde el primer corte); este `MOROSO` es solo 2 cortes o más.
   */
  suspensionActual!: 'SUSPENDIDO' | 'MOROSO' | null;
  esquema!: 'mensual' | 'ciclo';
  desdeMes!: string | null;
  meses!: number;
  /** Ciclo: fin del ciclo configurado que contiene el inicio de la nueva vigencia, o nulo. */
  vigenteHastaSugerida!: string | null;
  rango!: { min: string; max: string } | null;
  /** Residentes: lo que arma la anualidad (REQ-59). */
  anualidad!: { vencidas: { desde: string; meses: number } | null; desde: string; hasta: string } | null;
  /** Spec 036: solo con `reanudarTagId` y el TAG aún suspendido; nulo en los demás. Con él, `estadoActual`, `desdeMes` y `meses` se calculan como si no estuviera suspendido. */
  reanuda!: ReanudaDto | null;
}

/** Spec 043: el ticket con una anulación por autorizar que impide cobrar un TAG o una casa. */
export class AnulacionPorAutorizarDto {
  solicitudId!: string;
  ticketId!: string;
  folio!: number;
}

export class AvisoPropuestaDto {
  tagId!: string;
  numero!: string;
  /**
   * `CUBIERTO_POR_CASA` (spec 008): lo cubre la cuota de la casa (ver `cuotaCasa`); no se cobra por TAG. `SACADO` ya no existe (spec 017, D-8).
   * `SUSPENDIDO` (spec 019): el TAG o su casa están suspendidos; no se cobra hasta reanudar (y con la casa suspendida no hay `cuotaCasa`).
   * `ANULACION_PENDIENTE` (spec 043): un ticket que lo cobró o lo dio de alta tiene una anulación por autorizar (`anulacion`); no se cobra ni se
   * repone hasta que se resuelva.
   */
  motivo!: 'SIN_COBRO' | 'CANCELADO' | 'PENDIENTE_ACTIVAR' | 'CUBIERTO_POR_CASA' | 'SUSPENDIDO' | 'ANULACION_PENDIENTE';
  /** Solo en `ANULACION_PENDIENTE`: el ticket y su solicitud. */
  anulacion?: AnulacionPorAutorizarDto;
}

/** Cuota de la casa propuesta (spec 008, R-5): misma regla que la mensualidad de un TAG. */
export class PropuestaCuotaCasaDto {
  unidadId!: string;
  clave!: string;
  /** AAAA-MM; nulo si la casa nunca ha pagado (la primera venta de TAG exige al menos una cuota, P-6). */
  pagadoHasta!: string | null;
  estadoActual!: string;
  /**
   * Spec 017 (D-3): etiqueta de SUSPENDER (`SUSPENDIDO` en el primer corte sin pagar, `MOROSO` desde el segundo); nulo en otro estado.
   * La etiqueta "Moroso" de la web es cualquier SUSPENDER (desde el primer corte); este `MOROSO` es solo 2 cortes o más.
   */
  suspensionActual!: 'SUSPENDIDO' | 'MOROSO' | null;
  desdeMes!: string;
  meses!: number;
  precioUnitarioCentavos!: number;
  tagsCubiertos!: TagCubiertoDto[];
  /** Spec 036: solo con `reanudarCasa` y la casa aún suspendida; nulo en los demás. */
  reanuda!: ReanudaDto | null;
}

/** Spec 043: la casa cuya cuota no se cobra por una anulación pendiente. */
export class CasaPorAutorizarDto extends AnulacionPorAutorizarDto {
  unidadId!: string;
  clave!: string;
}

export class PropuestaDto {
  titularId!: string;
  nombre!: string;
  renglones!: PropuestaRenglonDto[];
  avisos!: AvisoPropuestaDto[];
  /**
   * Spec 052: solo con `anulaTicketId`: los TAGs cuyo número se podrá usar otra vez al cobrar, como si el ticket ya estuviera anulado (los mismos que
   * `TicketDetalleDto.tagsReutilizables` de un anulado). La propuesta también se arma sobre ese estado.
   */
  tagsReutilizables?: TagReutilizableDto[];
  /** Solo en una privada por casa y con un residente con casa (spec 008); tampoco sale con `casaPorAutorizar`. */
  cuotaCasa?: PropuestaCuotaCasaDto;
  /** Spec 043: la cuota de la casa no se cobra porque el ticket que la cobró tiene una anulación por autorizar. Solo sale en ese caso. */
  casaPorAutorizar?: CasaPorAutorizarDto;
}

/**
 * `reanudarTagId` o `reanudarCasa` (excluyentes: los dos, 400 `VALIDACION`; spec 036): la propuesta trae lo que se reactiva más solo lo que
 * el titular debe, sin repetir el aviso `SUSPENDIDO` de ese TAG. Si ya no está suspendido (o no se puede cobrar), se ignora y `reanuda` es nulo.
 */
export class ConsultaPropuestaDto {
  @IsUUID() titularId!: string;
  @IsOptional() @IsUUID() reanudarTagId?: string;
  @IsOptional() @IsIn(['true']) reanudarCasa?: 'true';
  /**
   * Spec 052: la propuesta del cobro de «Anular y cobrar de nuevo», como si ese ticket VIGENTE del titular ya estuviera anulado (sin escribir nada).
   * Mismos errores que `anulaTicketId` en la vista previa.
   */
  @IsOptional() @IsUUID() anulaTicketId?: string;
}

export class ConsultaTicketsDto {
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'AAAA-MM-DD' }) desde?: string;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'AAAA-MM-DD' }) hasta?: string;
  @IsOptional() @IsUUID() cajeroId?: string;
  @IsOptional() @IsIn(['en_espera', 'vigente', 'anulado', 'descartado']) estado?: string;
  @IsOptional() @IsIn(['activa', 'todas']) privada?: 'activa' | 'todas';
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) pagina?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) tamano?: number;
}

export class ConsultaPdfDto {
  @IsOptional() @IsIn(['80mm', 'carta']) formato?: '80mm' | 'carta';
}

export class TicketFilaDto {
  id!: string;
  folio!: number | null;
  estado!: string;
  fecha!: string;
  titular!: string;
  /** Nulo en un ticket cobrado en línea (spec 020 F2). */
  cajeroId!: string | null;
  /** El nombre del cajero, o `En línea` si el ticket lo cobró la pasarela de pago (`autor = 'sistema'`). */
  cajeroNombre!: string;
  /** `usuario`: lo cobró un cajero en la caja; `sistema`: la pasarela de pago en línea (spec 020 F2). */
  autor!: 'usuario' | 'sistema';
  /** `efectivo`, `tarjeta`, `transferencia` o `en_linea` (spec 020 F2). */
  metodo!: string;
  /** El importe del ticket. */
  totalCentavos!: number;
  /**
   * Spec 043: lo que entró con él ese día, igual que en el corte y el reporte: el importe menos el saldo que venía del anulado al que sustituye.
   * También en un anulado que conserva su cobro (lo devuelto sale aparte, el día en que se entregó). 0 en uno en espera o descartado, en un
   * anulado de antes de la 043 y en un pago en línea anulado. Las filas suman `totalCentavos` de la página.
   */
  entroCentavos!: number;
  /** Spec 044: si se cobró con factura; en qué va está en el detalle (`factura`). */
  requiereFactura!: boolean;
  privada!: { id: string; nombre: string };
}

export class TotalPrivadaDto {
  privadaId!: string;
  nombre!: string;
  /** Todos los del filtro, como `cantidad`: también los anulados y las entregas en $0, que no suman dinero. */
  tickets!: number;
  /** Suma de `entroCentavos`. */
  totalCentavos!: number;
}

export class PaginaTicketsDto {
  items!: TicketFilaDto[];
  cantidad!: number;
  pagina!: number;
  tamano!: number;
  /** Lo que entró con los tickets del filtro (REQ-121): la suma de `entroCentavos` de todas las páginas; no resta las devoluciones. */
  totalCentavos!: number;
  totalesPorPrivada!: TotalPrivadaDto[] | null;
}

/** Spec 040: el otro ticket de una sustitución (el anulado o el que lo sustituye). */
export class TicketLigadoDto {
  id!: string;
  folio!: number;
  estado!: string;
  /**
   * `false`: lo cobró otra persona y un cajero no puede abrirlo (`GET /tickets/:id` le da 404); se muestra el folio sin enlace. Sí puede abrir el
   * de otro si está anulado y todavía se puede cobrar de nuevo (spec 043).
   */
  puedeVerlo!: boolean;
}

/** Spec 043: dinero que salió, con su forma y su momento (ISO 8601). */
export class DevolucionTicketDto {
  montoCentavos!: number;
  metodo!: 'efectivo' | 'transferencia';
  en!: string;
}

/** Spec 043: lo que quedó sin devolver de un ticket anulado. */
export class SaldoSinDevolverDto {
  centavos!: number;
  /** ISO 8601. */
  venceEn!: string;
  /** `disponible`; `usado`, en el ticket `sustituidoPor`; `perdido`, venció sin que nadie lo usara (se queda en la caja). */
  estado!: 'disponible' | 'usado' | 'perdido';
}

/** Spec 043: un plazo (48 horas para anular; 24 para cobrar de nuevo, spec 052), con el reloj de la base. */
export class PlazoDto {
  /** ISO 8601; nulo si no vence (pago en línea). */
  hasta!: string | null;
  vencido!: boolean;
}

/** Spec 043: la anulación por autorizar de un ticket. */
export class AnulacionPendienteDto {
  solicitudId!: string;
  solicitadaPor!: { id: string; nombre: string };
  motivo!: string;
  /** Lo que se pidió devolver (0 con `metodo` nulo: nada); nulo en las de antes de la 043 y en un pago en línea. */
  devolucion!: { montoCentavos: number; metodo: 'efectivo' | 'transferencia' | null } | null;
  /** ISO 8601. */
  en!: string;
}

/** Spec 041: un TAG que canceló la anulación y cuyo número se puede usar otra vez al cobrar de nuevo. */
export class TagReutilizableDto {
  tagId!: string;
  numero!: string;
  /** Cómo lo dio de alta el ticket anulado. Con `reposicion`, `repone` puede ser nulo si el TAG al que reponía ya no está activo. */
  origen!: 'nuevo' | 'reposicion';
  vehiculoId!: string | null;
  /** Si era una reposición: el TAG al que reponía (el que hoy tiene ese número), para armarla otra vez. Nulo si era un TAG nuevo o si ese TAG ya no está activo. */
  repone!: { tagId: string; numero: string } | null;
}

export class TicketDetalleDto extends VistaPreviaDto {
  requiereFactura!: boolean;
  /** Nula si no pidió factura. */
  factura!: FacturaTicketDto | null;
  id!: string;
  folio!: number | null;
  estado!: string;
  fecha!: string;
  titular!: { id: string; nombre: string };
  /** Nulo en un ticket cobrado en línea (spec 020 F2): no tiene cajero. */
  cajero!: PersonaDto | null;
  /** `usuario`: lo cobró un cajero en la caja; `sistema`: la pasarela de pago en línea (spec 020 F2). */
  autor!: 'usuario' | 'sistema';
  /** `efectivo`, `tarjeta`, `transferencia` o `en_linea` (spec 020 F2). */
  metodo!: string;
  referencia!: string | null;
  observaciones!: string | null;
  anuladoEn!: string | null;
  anuladoMotivo!: string | null;
  /** Quién solicitó la anulación; nulo si el ticket no está anulado. */
  anuladoPor!: { id: string; nombre: string } | null;
  /** Quién la autorizó; nulo si el ticket no está anulado o si se anuló sin autorización (spec 052). */
  anuladoAutorizoPor!: { id: string; nombre: string } | null;
  /** Spec 052: se anuló con «Anular y cobrar de nuevo», sin solicitud ni autorización; el ticket que lo sustituye es `sustituidoPor`. */
  anulacionSinAutorizacion!: boolean;
  /** Spec 040: el ticket anulado al que sustituye este; nulo si no sustituye a ninguno. */
  sustituyeA!: TicketLigadoDto | null;
  /** Spec 040: el ticket que sustituye a este (vigente o también anulado); nulo si no tiene. Un anulado sin él se puede cobrar de nuevo. */
  sustituidoPor!: TicketLigadoDto | null;
  /** Spec 043: lo que se devolvió al anular este ticket; nulo si no se devolvió nada, si no está anulado o si se anuló antes de la 043. */
  devolucion!: DevolucionTicketDto | null;
  /**
   * Spec 043: lo que no se devolvió de este ticket anulado. Es un dato: solo se usa en el cobro que lo sustituye y la caja lo muestra ahí. Nulo si no
   * está anulado, si se anuló antes de la 043 o en un pago en línea.
   */
  saldoSinDevolver!: SaldoSinDevolverDto | null;
  /** Spec 043: del total de este ticket, lo que venía del anulado al que sustituye; 0 en los demás. Lo que entró con él es `totalCentavos` menos esto. */
  declare saldoAplicadoCentavos: number;
  /** Spec 043: lo que sobró del saldo y se devolvió al cobrar este ticket; nulo si no sobró nada. */
  devolucionSobrante!: DevolucionTicketDto | null;
  /** Spec 043: hasta cuándo se puede pedir la anulación de un ticket vigente; nulo en los demás. */
  plazoAnular!: PlazoDto | null;
  /** Spec 043: hasta cuándo se puede cobrar de nuevo un anulado; nulo si no está anulado o si ya tiene sustituto. */
  plazoCobrarDeNuevo!: PlazoDto | null;
  /** Spec 043: la anulación por autorizar de un ticket vigente; nula si no hay. */
  anulacionPendiente!: AnulacionPendienteDto | null;
  /**
   * Spec 041: los TAGs cuyo número se puede usar otra vez en el cobro que sustituya a este ticket (`sustituyeTicketId`); incluye los de los
   * tickets que este sustituyó. Vacío si no está anulado o si ya tiene sustituto.
   */
  tagsReutilizables!: TagReutilizableDto[];
  descuento!: DescuentoTicketDto | null;
  /**
   * Spec 025: el cargo por servicio en línea de un ticket `en_linea` pagado por SPEI ($6.00 con IVA incluido); 0 en los demás. No es un
   * renglón ni parte de `totalCentavos`: lo pagado fue `totalCentavos` + `cargoServicioCentavos`.
   */
  cargoServicioCentavos!: number;
}
