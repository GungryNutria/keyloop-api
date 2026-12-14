import { IsBoolean, IsOptional, IsString, IsUUID, Length, Matches } from 'class-validator';

export class CrearCalleDto {
  @IsString() @Length(1, 80) nombre!: string;
  /** Clave corta para la clave de unidad, p. ej. UNO. */
  @Matches(/^[A-Za-z0-9]{1,10}$/, { message: '1 a 10 letras o números' }) claveCorta!: string;
}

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
