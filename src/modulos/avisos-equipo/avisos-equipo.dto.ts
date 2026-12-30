import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { ArrayNotEmpty, ArrayUnique, IsArray, IsIn, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import type { Rol } from '../../core/matriz';

const PARA = ['cajero', 'supervisor', 'administrador'] as const;
/** Fecha y hora de pared, sin zona: la de la privada. */
const HORA_LOCAL = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])T([01]\d|2[0-3]):[0-5]\d$/;
const recortado = ({ value }: { value: unknown }): unknown => (typeof value === 'string' ? value.trim() : value);

export class CrearAvisoDto {
  @Transform(recortado) @IsString() @MinLength(1) @MaxLength(60) titulo!: string;
  @Transform(recortado) @IsString() @MinLength(1) @MaxLength(280) texto!: string;
  /** Los roles que lo ven. */
  @ApiProperty({ enum: PARA, isArray: true })
  @IsArray() @ArrayNotEmpty() @ArrayUnique() @IsIn(PARA, { each: true }) roles!: Rol[];
  /** `AAAA-MM-DDTHH:mm` en la hora de la privada. Nulo o ausente: ahora. */
  @IsOptional() @Matches(HORA_LOCAL, { message: 'debe ser AAAA-MM-DDTHH:mm' }) inicio?: string | null;
  /** `AAAA-MM-DDTHH:mm` en la hora de la privada. */
  @Matches(HORA_LOCAL, { message: 'debe ser AAAA-MM-DDTHH:mm' }) fin!: string;
}

class AvisoBaseDto {
  id!: string;
  titulo!: string;
  texto!: string;
  /** El nombre de quien lo publicó. */
  autor!: string;
  @ApiProperty({ enum: PARA, isArray: true })
  roles!: Rol[];
  inicio!: string;
  fin!: string;
}

export class AvisoDto extends AvisoBaseDto {
  @ApiProperty({ enum: ['vigente', 'programado', 'terminado', 'retirado'] })
  estado!: 'vigente' | 'programado' | 'terminado' | 'retirado';
  retiradoEn!: string | null;
}

export class MiAvisoDto extends AvisoBaseDto {
  /** Ya tocó «Entendido»: sale en la tarjeta, no en la ventana. */
  entendido!: boolean;
}

export class MisAvisosDto {
  /** La privada de la respuesta: la web descarta las de otra. */
  privadaId!: string;
  /** Los vigentes para su rol, del más antiguo al más nuevo. */
  avisos!: MiAvisoDto[];
}
