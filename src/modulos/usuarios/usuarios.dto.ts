import { IsArray, IsBoolean, IsIn, IsOptional, IsString, IsUUID, Length, Matches, MaxLength, MinLength, ValidateIf } from 'class-validator';

export const REGEX_USUARIO = /^[a-z0-9][a-z0-9._-]{2,49}$/;
/** Mínimo al fijar una contraseña del personal (alta, restablecer, cambiar la propia y arranque). El login no lo exige: las anteriores siguen sirviendo. */
export const CONTRASENA_MINIMA = 12;
export type RolEmpresa = 'administrador' | 'supervisor' | 'cajero';

export class CrearUsuarioDto {
  @Matches(REGEX_USUARIO, { message: 'minúsculas, números, punto, guion o guion bajo (3 a 50)' })
  usuario!: string;

  @IsString()
  @Length(1, 100)
  nombre!: string;

  @IsIn(['administrador', 'supervisor', 'cajero'])
  rol!: RolEmpresa;

  /** Obligatorio, con al menos una, para supervisor y cajero. */
  @IsOptional()
  @IsArray()
  @IsUUID('all', { each: true })
  privadaIds?: string[];

  @IsString()
  @MinLength(CONTRASENA_MINIMA)
  @MaxLength(200)
  contrasena!: string;
}

export class EditarUsuarioDto {
  @IsOptional()
  @IsString()
  @Length(1, 100)
  nombre?: string;

  @IsOptional()
  @IsIn(['administrador', 'supervisor', 'cajero'])
  rol?: RolEmpresa;

  @IsOptional()
  @IsArray()
  @IsUUID('all', { each: true })
  privadaIds?: string[];

  // No `@IsOptional`: dejaría pasar null.
  @ValidateIf((_, valor) => valor !== undefined)
  @IsString()
  @MinLength(CONTRASENA_MINIMA)
  @MaxLength(200)
  contrasena?: string;

  @IsOptional()
  @IsBoolean()
  activo?: boolean;
}

export class UsuarioDto {
  id!: string;
  usuario!: string;
  nombre!: string;
  rol!: RolEmpresa;
  activo!: boolean;
  privadaIds!: string[];
}
