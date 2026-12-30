import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength, ValidateNested } from 'class-validator';
import { MAX_VEHICULOS_PRE_REGISTRO } from '../../core/documentos';
import { DocumentosAltaDto } from '../altas-en-espera/altas-en-espera.dto';
import { VehiculoNuevoDto } from '../titulares/titulares.dto';

export class CrearPreRegistroDto {
  @IsIn(['residente', 'proveedor', 'escolar']) tipo!: 'residente' | 'proveedor' | 'escolar';
  /** Obligatoria en residente; en los demás no se admite. */
  @IsOptional() @IsUUID() unidadId?: string;
}

export class UnidadPreRegistroDto {
  id!: string;
  clave!: string;
}

export class PreRegistroCreadoDto {
  /** También es el `altaId` de `/altas-en-espera/:altaId/…` y el `documentosAlta` al registrar. */
  id!: string;
  /** Para el QR, `<origen de la web>/registro#<token>`. No se puede volver a consultar. */
  token!: string;
  /** 48 horas desde que se creó el pre-registro; un QR nuevo no lo alarga. */
  venceEn!: string;
  tipo!: 'residente' | 'proveedor' | 'escolar';
  unidad!: UnidadPreRegistroDto | null;
  /** Si se puede mandar el enlace por correo. */
  correoDisponible!: boolean;
}

export class NombrePersonaDto {
  nombre!: string;
}

/** Sin datos de la persona y sin el código, que solo se ve en su celular. */
export class EstadoPreRegistroDto {
  id!: string;
  /** `vencido` también si se canceló. `tomado`: una caja lo tiene abierto. */
  estado!: 'sin_abrir' | 'abierto' | 'terminado' | 'tomado' | 'registrado' | 'vencido';
  venceEn!: string;
  tipo!: 'residente' | 'proveedor' | 'escolar';
  /** Nula si no es residente, o si ya se canceló o se purgó. */
  unidad!: UnidadPreRegistroDto | null;
  /** Cuándo se abrió el último QR en un celular. */
  abiertoEn!: string | null;
  terminadoEn!: string | null;
  tomadoPor!: NombrePersonaDto | null;
  tomadoEn!: string | null;
  correoDisponible!: boolean;
}

export class RetomarPreRegistroDto {
  /** El que la persona ve en su celular al terminar. */
  @Matches(/^\d{6}$/) codigo!: string;
  /** Ya se avisó que otra persona lo tiene abierto y se decidió tomarlo. */
  @IsOptional() @IsBoolean() tomar?: boolean;
}

export class EnviarCorreoPreRegistroDto {
  /** A dónde se manda; una sola dirección. No se guarda. */
  @IsString() @MaxLength(254) correo!: string;
  /** El del QR que está en pantalla, el que dio crear o el último QR nuevo. Se manda ese mismo enlace: el QR no cambia. */
  @Matches(/^[\w-]{43}$/) token!: string;
}

export class CorreoPreRegistroDto {
  enviadoEn!: string;
  /** Cuántos envíos le quedan a este pre-registro. */
  restantes!: number;
}

export class VehiculoPreRegistroDto {
  marcaModelo?: string;
  placas?: string;
}

export class PreRegistroRetomadoDto {
  id!: string;
  venceEn!: string;
  terminadoEn!: string;
  tipo!: 'residente' | 'proveedor' | 'escolar';
  unidad!: UnidadPreRegistroDto | null;
  nombre!: string | null;
  tenencia!: 'propietario' | 'inquilino' | null;
  celular!: string | null;
  correo!: string | null;
  razonSocial!: string | null;
  puesto!: string | null;
  alumno!: string | null;
  nivel!: string | null;
  escuela!: string | null;
  vehiculos!: VehiculoPreRegistroDto[];
  /** Lo subido, lo firmado y lo que falta, como `GET /altas-en-espera/:altaId`. */
  documentos!: DocumentosAltaDto;
}

/**
 * Reemplaza todo lo capturado; el tipo no cambia. Las reglas del alta (`POST /titulares`) más la tenencia, obligatoria en residente. Lo que no es de su
 * tipo no se guarda.
 */
export class GuardarPreRegistroDto {
  @IsString() @MaxLength(120) nombre!: string;
  @IsString() @MaxLength(40) celular!: string;
  @IsOptional() @IsString() @MaxLength(254) correo?: string | null;
  /** Obligatoria en residente; en los demás no se admite. */
  @IsOptional() @IsUUID() unidadId?: string | null;
  @IsOptional() @IsString() @MaxLength(40) tenencia?: string | null;
  @IsOptional() @IsString() @MaxLength(120) razonSocial?: string | null;
  @IsOptional() @IsString() @MaxLength(40) puesto?: string | null;
  @IsOptional() @IsString() @MaxLength(120) alumno?: string | null;
  @IsOptional() @IsString() @MaxLength(40) nivel?: string | null;
  @IsOptional() @IsString() @MaxLength(120) escuela?: string | null;
  /** Vacío: no tiene. */
  @ApiProperty({ type: [VehiculoNuevoDto], maxItems: MAX_VEHICULOS_PRE_REGISTRO })
  @IsArray() @ArrayMaxSize(MAX_VEHICULOS_PRE_REGISTRO) @ValidateNested({ each: true }) @Type(() => VehiculoNuevoDto) vehiculos!: VehiculoNuevoDto[];
}
