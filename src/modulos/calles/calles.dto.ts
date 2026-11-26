import { IsOptional, IsString, Length, Matches } from 'class-validator';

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
}
