import { Transform } from 'class-transformer';
import { IsBoolean, IsOptional, IsString, IsUUID, Length, Matches } from 'class-validator';

export class CrearCalleDto {
  @IsString() @Length(1, 80) nombre!: string;
  /** Clave corta para la clave de unidad, p. ej. UNO. Sin ella la genera el servidor, sin repetir otra de la privada. */
  @IsOptional() @Matches(/^[A-Za-z0-9]{1,10}$/, { message: '1 a 10 letras o números' }) claveCorta?: string;
  /** Spec 058 (E4): su colonia; sin ella queda en «Sin colonia». */
  @IsOptional() @IsUUID() coloniaId?: string;
}

/** Para cambiarla de colonia, `POST /domicilios/mover`. */
export class EditarCalleDto {
  @IsOptional() @IsString() @Length(1, 80) nombre?: string;
  @IsOptional() @Matches(/^[A-Za-z0-9]{1,10}$/, { message: '1 a 10 letras o números' }) claveCorta?: string;
}

export class CalleDto {
  id!: string;
  nombre!: string;
  claveCorta!: string;
  /** Unidades activas de la calle (spec 009, R-4). */
  unidades!: number;
}

/** Los cuatro últimos solo llegan con `detalle=true` o `coloniaId` (spec 058): sin ellos la lista es la de siempre. */
export class CalleListaDto extends CalleDto {
  /** Edificios activos. */
  edificios?: number;
  /** Titulares activos en sus casas. */
  residentes?: number;
  /** Nulos: la calle no tiene colonia. */
  coloniaId?: string | null;
  colonia?: string | null;
}

export class ConsultaCallesDto {
  /** Solo las calles de esa colonia. */
  @IsOptional() @IsUUID() coloniaId?: string;
  /** Agrega a cada calle su colonia y cuántos edificios tiene. */
  @IsOptional() @Transform(({ value }) => value === 'true' || value === true) @IsBoolean() detalle?: boolean;
}

export class ColoniaDto {
  id!: string;
  nombre!: string;
  /** Calles activas de la colonia. */
  calles!: number;
  /** Casas activas de sus calles. */
  unidades!: number;
  residentes!: number;
}

export class EdificioDto {
  id!: string;
  nombre!: string;
  /** Nulo: sin capturar. */
  dentroFraccionamiento!: boolean | null;
  /** Casas activas del edificio. */
  unidades!: number;
  residentes!: number;
}

export class EdificiosDeCalleDto {
  edificios!: EdificioDto[];
  /** Casas activas de la calle que no están en un edificio. */
  sinEdificio!: number;
  residentesSinEdificio!: number;
}

export class ConsultaUnidadesDto {
  /** Sin él, las casas de la calle que no tienen edificio. */
  @IsOptional() @IsUUID() edificioId?: string;
}

export class UnidadDeCalleDto {
  id!: string;
  interior!: string;
  clave!: string;
  /** Si vive alguien ahí hoy; nunca quién. */
  conResidentes!: boolean;
  /** Cuántos titulares activos. */
  residentes!: number;
}

/** Spec 009, R-1: mueve todas las unidades activas de la calle a otra calle activa de la privada. */
export class TransferirCalleDto {
  @IsUUID() calleDestinoId!: string;
  /** Da de baja la calle de origen al terminar (P4). */
  @IsOptional() @IsBoolean() darDeBaja?: boolean;
}

export class UnidadTransferidaDto {
  id!: string;
  claveAntes!: string;
  claveDespues!: string;
}

export class TransferenciaCalleDto {
  origen!: CalleDto;
  destino!: CalleDto;
  unidades!: UnidadTransferidaDto[];
  origenEnBaja!: boolean;
}
