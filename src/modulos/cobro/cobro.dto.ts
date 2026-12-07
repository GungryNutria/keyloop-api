import { Type } from 'class-transformer';
import {
  IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, ValidateNested,
} from 'class-validator';
import { CrearTitularDto, TagNuevoDto, VehiculoNuevoDto } from '../titulares/titulares.dto';

export type EsquemaDto = 'mensual' | 'anual' | 'ciclo';
export type MetodoDto = 'efectivo' | 'tarjeta' | 'transferencia';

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

export class DescuentoBorradorDto {
  @IsOptional() @IsUUID() descuentoId?: string;
  /** El descuento libre es de la fase E3: se rechaza. */
  @IsOptional() libre?: object;
}

export class AjusteDto {
  @IsInt() @Min(0) montoCentavos!: number;
  @IsOptional() @IsString() @MaxLength(200) motivo?: string;
}

export class BorradorDto {
  @IsOptional() @IsUUID() titularId?: string;
  @IsOptional() @ValidateNested() @Type(() => AltaDto) alta?: AltaDto;
  @IsArray() @ValidateNested({ each: true }) @Type(() => RenglonBorradorDto) renglones!: RenglonBorradorDto[];
  @IsOptional() @ValidateNested() @Type(() => ExtrasDto) extras?: ExtrasDto;
  @IsOptional() @ValidateNested() @Type(() => DescuentoBorradorDto) descuento?: DescuentoBorradorDto;
  @IsOptional() @ValidateNested() @Type(() => AjusteDto) ajuste?: AjusteDto;
  @IsIn(['efectivo', 'tarjeta', 'transferencia']) metodo!: MetodoDto;
  @IsOptional() @IsString() @MaxLength(100) referencia?: string;
  @IsOptional() @IsString() @MaxLength(300) observaciones?: string;
  /** Factura: es de la fase E2; con `true` se rechaza. */
  @IsOptional() @IsBoolean() requiereFactura?: boolean;
}

export class CrearTicketDto extends BorradorDto {
  /** El total que vio el cajero; si el servidor calcula otro, 409 TOTAL_CAMBIO con la vista previa nueva. */
  @IsInt() @Min(1) totalEsperadoCentavos!: number;
}

export class RenglonVistaDto {
  tipo!: 'mensual' | 'anual' | 'ciclo' | 'nuevo_tag' | 'reposicion' | 'porta_tag';
  tagId!: string | null;
  numero!: string | null;
  /** Vista previa: el TAG nuevo o la reposición todavía no tiene número válido (`numero` va null). En `nuevo_tag`: algún TAG nuevo del ticket sin número. Siempre false en un ticket real. */
  sinNumero!: boolean;
  desdeMes!: string | null;
  hastaMes!: string | null;
  mesesCubiertos!: number | null;
  mesesCobrados!: number | null;
  vigenteHasta!: string | null;
  cantidad!: number;
  precioUnitarioCentavos!: number;
  importeCentavos!: number;
}

export class TagResultadoDto {
  tagId!: string | null;
  /** null mientras el TAG nuevo no tiene número válido (solo vista previa). */
  numero!: string | null;
  sinNumero!: boolean;
  estadoActual!: string;
  estadoNuevo!: string;
  pagadoHastaAnterior!: string | null;
  pagadoHastaNuevo!: string;
}

export class VistaPreviaDto {
  renglones!: RenglonVistaDto[];
  tags!: TagResultadoDto[];
  subtotalCentavos!: number;
  ajusteCentavos!: number;
  descuentoCentavos!: number;
  extrasCentavos!: number;
  totalSinIvaCentavos!: number;
  ivaBp!: number;
  ivaCentavos!: number;
  totalCentavos!: number;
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

export class TicketCreadoDto extends VistaPreviaDto {
  id!: string;
  folio!: number;
  estado!: string;
  tagsCreados!: TagCreadoDto[];
}

export class PropuestaRenglonDto {
  tagId!: string;
  numero!: string;
  estadoActual!: string;
  esquema!: 'mensual' | 'ciclo';
  desdeMes!: string | null;
  meses!: number;
  /** Ciclo: fin del ciclo configurado que contiene el inicio de la nueva vigencia, o nulo. */
  vigenteHastaSugerida!: string | null;
  rango!: { min: string; max: string } | null;
  /** Residentes: lo que arma la anualidad (REQ-59). */
  anualidad!: { vencidas: { desde: string; meses: number } | null; desde: string; hasta: string } | null;
}

export class AvisoPropuestaDto {
  tagId!: string;
  numero!: string;
  motivo!: 'SACADO' | 'SIN_COBRO' | 'CANCELADO' | 'PENDIENTE_ACTIVAR';
}

export class PropuestaDto {
  titularId!: string;
  nombre!: string;
  renglones!: PropuestaRenglonDto[];
  avisos!: AvisoPropuestaDto[];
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
  cajeroId!: string;
  cajeroNombre!: string;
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
  cajero!: { id: string; nombre: string };
  metodo!: string;
  referencia!: string | null;
  observaciones!: string | null;
  anuladoEn!: string | null;
  anuladoMotivo!: string | null;
  /** Quién solicitó la anulación; nulo si el ticket no está anulado. */
  anuladoPor!: { id: string; nombre: string } | null;
  /** Quién la autorizó; nulo si el ticket no está anulado. */
  anuladoAutorizoPor!: { id: string; nombre: string } | null;
}
