import { ApiSchema } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, ValidateIf, ValidateNested,
} from 'class-validator';
import { METODOS_CAJA } from '../../core/metodos-pago';
import type { Metodo, MetodoCaja } from '../../core/tipos';
import { PersonaDto } from '../solicitudes/solicitudes.dto';
import { CrearTitularDto, TagNuevoDto, VehiculoNuevoDto } from '../titulares/titulares.dto';

export type EsquemaDto = 'mensual' | 'anual' | 'ciclo';
/** La caja cobra con `METODOS_CAJA`: `en_linea` es solo de la pasarela (spec 020 F2), así que aquí es 400. */
export type MetodoDto = MetodoCaja;

export class AltaDto {
  /** Titular nuevo (si no, el borrador trae `titularId`). Sus TAGs van en `tags`. */
  @IsOptional() @ValidateNested() @Type(() => CrearTitularDto) titular?: CrearTitularDto;
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => VehiculoNuevoDto) vehiculos?: VehiculoNuevoDto[];
  @IsArray() @ValidateNested({ each: true }) @Type(() => TagNuevoDto) tags!: TagNuevoDto[];
}

export class RenglonBorradorDto {
  /** Un TAG que ya existe, o... */
  @IsOptional() @IsUUID() tagId?: string;
  /** ...un TAG de `alta.tags`, por su posición. */
  @IsOptional() @IsInt() @Min(0) tagIndiceAlta?: number;
  @IsIn(['mensual', 'anual', 'ciclo']) esquema!: EsquemaDto;
  /** Mensual: cuántos meses. Con anualidad, los meses vencidos que van antes (REQ-59). */
  @IsOptional() @IsInt() @Min(1) @Max(60) meses?: number;
  /** Mensual: primer mes (AAAA-MM); por omisión, el siguiente al pagado hasta o el mes en curso. */
  @IsOptional() @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, { message: 'AAAA-MM' }) desde?: string;
  /** Ciclo: "Vigente hasta" (AAAA-MM-DD), obligatoria (REQ-96). */
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'AAAA-MM-DD' }) vigenteHasta?: string;
  @IsOptional() @IsUUID() cicloId?: string;
}

export class ReposicionDto {
  @IsUUID() tagAnteriorId!: string;
  @IsString() numeroNuevo!: string;
}

export class ExtrasDto {
  /** Cuántos TAGs nuevos se venden (concepto de venta). */
  @IsOptional() @IsInt() @Min(0) @Max(50) nuevoTag?: number;
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => ReposicionDto) reposicion?: ReposicionDto[];
  @IsOptional() @IsInt() @Min(0) @Max(50) portaTag?: number;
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
  /** Primer mes (AAAA-MM); por omisión, el siguiente al pagado por la casa o el periodo en curso. */
  @IsOptional() @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, { message: 'AAAA-MM' }) desde?: string;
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
  /** Factura: es de la fase E2; con `true` se rechaza. */
  @IsOptional() @IsBoolean() requiereFactura?: boolean;
}

/**
 * Un borrador con otro método que el de la caja: `en_linea` lo pone solo el servidor (el Pagar del portal y la confirmación del pago,
 * spec 020 F2), nunca un DTO de la caja.
 */
export type BorradorCon<M extends Metodo> = Omit<BorradorDto, 'metodo'> & { metodo: M };
/** Lo que el núcleo del cobro acepta: el borrador de la caja o el del pago en línea (spec 020 F2). */
export type BorradorACobrar = BorradorCon<Metodo>;

export class CrearTicketDto extends BorradorDto {
  /** El total que vio el cajero; si el servidor calcula otro, 409 TOTAL_CAMBIO con la vista previa nueva. */
  @IsInt() @Min(1) totalEsperadoCentavos!: number;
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
}

/**
 * La vista previa de la caja (`POST /cobro/vista-previa`). En el contrato conserva el nombre `VistaPreviaDto` (lo usan los tipos de la
 * web); en el código, `VistaPreviaDto` es la base que comparten el ticket y el portal.
 */
// OJO: este nombre es contrato (la web usa `components['schemas']['VistaPreviaDto']`). Si se quita o cambia, el schema se llama como la
// clase y los tipos de la web dejan de compilar; ninguna otra clase debe registrar el schema `VistaPreviaDto` (chocarían).
@ApiSchema({ name: 'VistaPreviaDto' })
export class VistaPreviaCobroDto extends VistaPreviaDto {
  /**
   * Spec 027 (R2): los TAGs que da de alta este ticket sin cobrarles ningún mes, que nacen suspendidos (sin pagos registrados: no
   * entran al panel hasta cobrarles el mes en curso). Su número, o `""` si todavía no tiene un número válido. Vacío si ninguno.
   */
  tagsNacenSuspendidos!: string[];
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

export class TicketCreadoDto extends VistaPreviaDto {
  id!: string;
  folio!: number;
  estado!: string;
  tagsCreados!: TagCreadoDto[];
  descuento!: DescuentoTicketDto | null;
  /** La solicitud `descuento_libre` pendiente que creó el cobro con descuento (spec 006); nula sin descuento. */
  solicitudDescuentoId!: string | null;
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
  /**
   * Spec 027 (P1): solo en la caja y solo si es `true`: el TAG está suspendido automáticamente (sin pagos registrados) y el ticket que
   * cobre al menos el mes en curso le quita la suspensión. Ausente en lo demás.
   */
  reactivaSuspension?: boolean;
}

export class AvisoPropuestaDto {
  tagId!: string;
  numero!: string;
  /**
   * `CUBIERTO_POR_CASA` (spec 008): lo cubre la cuota de la casa (ver `cuotaCasa`); no se cobra por TAG. `SACADO` ya no existe (spec 017, D-8).
   * `SUSPENDIDO` (spec 019): el TAG o su casa están suspendidos; no se cobra hasta reanudar (y con la casa suspendida no hay `cuotaCasa`).
   */
  motivo!: 'SIN_COBRO' | 'CANCELADO' | 'PENDIENTE_ACTIVAR' | 'CUBIERTO_POR_CASA' | 'SUSPENDIDO';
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
  /** Spec 027 (P1): solo en la caja y solo si es `true`: la casa está suspendida automáticamente (nunca ha pagado cuota) y la cuota que cubra el mes en curso la reactiva. */
  reactivaSuspension?: boolean;
}

export class PropuestaDto {
  titularId!: string;
  nombre!: string;
  renglones!: PropuestaRenglonDto[];
  avisos!: AvisoPropuestaDto[];
  /** Solo en una privada por casa y con un residente con casa (spec 008). */
  cuotaCasa?: PropuestaCuotaCasaDto;
}

export class ConsultaPropuestaDto {
  @IsUUID() titularId!: string;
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
  totalCentavos!: number;
  privada!: { id: string; nombre: string };
}

export class TotalPrivadaDto {
  privadaId!: string;
  nombre!: string;
  tickets!: number;
  totalCentavos!: number;
}

export class PaginaTicketsDto {
  items!: TicketFilaDto[];
  cantidad!: number;
  pagina!: number;
  tamano!: number;
  /** Suma de los tickets vigentes del filtro (REQ-121). */
  totalCentavos!: number;
  totalesPorPrivada!: TotalPrivadaDto[] | null;
}

export class TicketDetalleDto extends VistaPreviaDto {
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
  /** Quién la autorizó; nulo si el ticket no está anulado. */
  anuladoAutorizoPor!: { id: string; nombre: string } | null;
  descuento!: DescuentoTicketDto | null;
  /**
   * Spec 025: el cargo por servicio en línea de un ticket `en_linea` pagado por SPEI ($6.00 con IVA incluido); 0 en los demás. No es un
   * renglón ni parte de `totalCentavos`: lo pagado fue `totalCentavos` + `cargoServicioCentavos`.
   */
  cargoServicioCentavos!: number;
}
