import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsIn, IsOptional, IsString, IsUUID, MaxLength, ValidateNested } from 'class-validator';
import { MAX_VEHICULOS_PRE_REGISTRO } from '../../core/documentos';

/**
 * Lo que ve y manda la persona en su celular (spec 051). Son DTO propios: aquí no van la nota, la facturación, los TAGs, los precios, quién hizo el QR ni
 * si su nombre o su teléfono ya estaban registrados.
 */
export class EnlaceRegistroDto {
  /** Lo que sigue a `#` en la dirección. */
  @IsString() @MaxLength(200) token!: string;
}

/** El tipo y la unidad no se mandan: los puso la caja. */
export class DatosRegistroDto extends EnlaceRegistroDto {
  @IsString() @MaxLength(120) nombre!: string;
  @IsString() @MaxLength(40) celular!: string;
  @IsOptional() @IsString() @MaxLength(254) correo?: string | null;
  /** Obligatoria en residente. */
  @IsOptional() @IsString() @MaxLength(40) tenencia?: string | null;
  /** De proveedor. */
  @IsOptional() @IsString() @MaxLength(120) razonSocial?: string | null;
  /** De escolar, obligatorio; con él, `alumno` y `nivel`, o `escuela`. */
  @IsOptional() @IsString() @MaxLength(40) puesto?: string | null;
  @IsOptional() @IsString() @MaxLength(120) alumno?: string | null;
  @IsOptional() @IsString() @MaxLength(40) nivel?: string | null;
  @IsOptional() @IsString() @MaxLength(120) escuela?: string | null;
}

export class VehiculoRegistroDto {
  @IsOptional() @IsString() @MaxLength(80) marcaModelo?: string;
  @IsOptional() @IsString() @MaxLength(20) placas?: string;
}

export class VehiculosRegistroDto extends EnlaceRegistroDto {
  /** La lista completa; vacía, no tiene. */
  @ApiProperty({ type: [VehiculoRegistroDto], maxItems: MAX_VEHICULOS_PRE_REGISTRO })
  @IsArray() @ArrayMaxSize(MAX_VEHICULOS_PRE_REGISTRO) @ValidateNested({ each: true }) @Type(() => VehiculoRegistroDto) vehiculos!: VehiculoRegistroDto[];
}

export class SubirRegistroDto {
  @IsIn(['ine', 'comprobante_domicilio', 'contrato_arrendamiento']) clase!: 'ine' | 'comprobante_domicilio' | 'contrato_arrendamiento';
  /** El `id` de `documentos.subidos` que se cambia. */
  @IsOptional() @IsUUID() reemplaza?: string;
}

export class DatosPersonaRegistroDto {
  nombre!: string | null;
  celular!: string | null;
  correo!: string | null;
  tenencia!: string | null;
  razonSocial!: string | null;
  puesto!: string | null;
  alumno!: string | null;
  nivel!: string | null;
  escuela!: string | null;
}

export class SubidoRegistroDto {
  /** Para `reemplaza`. El archivo no se puede abrir desde aquí. */
  id!: string;
  clase!: 'ine' | 'comprobante_domicilio' | 'contrato_arrendamiento';
  origen!: 'pdf' | 'fotos';
  /** Cuántas fotos; nulo en un PDF. */
  paginas!: number | null;
  subidoEn!: string;
}

export class DocumentosRegistroDto {
  /** Vacío si a su tipo no se le piden. */
  requeridos!: ('ine' | 'comprobante_domicilio' | 'contrato_arrendamiento')[];
  faltan!: ('ine' | 'comprobante_domicilio' | 'contrato_arrendamiento')[];
  subidos!: SubidoRegistroDto[];
}

export class FirmaHechaRegistroDto {
  clase!: 'aviso_privacidad' | 'reglamento';
  titulo!: string;
  firmadoEn!: string;
}

export class FirmaPendienteRegistroDto {
  clase!: 'aviso_privacidad' | 'reglamento';
  titulo!: string;
  /** `DATOS_CAMBIARON`: firmó con otro nombre. */
  motivo!: 'SIN_FIRMAR' | 'VERSION_NUEVA' | 'DATOS_CAMBIARON';
}

export class RegistroDto {
  estado!: 'llenando' | 'terminado';
  privada!: string;
  tipo!: 'residente' | 'proveedor' | 'escolar';
  /** La clave de su casa; nula si no es residente. */
  unidad!: string | null;
  venceEn!: string;
  /** El primer paso incompleto; con todo listo, `firmas` (ahí se termina). */
  paso!: 'datos' | 'vehiculos' | 'documentos' | 'firmas';
  datos!: DatosPersonaRegistroDto;
  /** Nulo: todavía no pasa por ese paso. */
  @ApiProperty({ type: [VehiculoRegistroDto], nullable: true })
  vehiculos!: VehiculoRegistroDto[] | null;
  documentos!: DocumentosRegistroDto;
  firmas!: FirmaHechaRegistroDto[];
  firmasPendientes!: FirmaPendienteRegistroDto[];
  /** Los 6 dígitos para la caja. Solo con `estado` = `terminado`. */
  codigo!: string | null;
}

export class DocumentoPorFirmarRegistroDto {
  clase!: 'aviso_privacidad' | 'reglamento';
  titulo!: string;
}

export class FirmaRegistroDto {
  /** Para `/firma/texto` y `/firma/firmar`. */
  token!: string;
  /** 30 minutos, o menos si el registro vence antes. */
  venceEn!: string;
  documentos!: DocumentoPorFirmarRegistroDto[];
}
