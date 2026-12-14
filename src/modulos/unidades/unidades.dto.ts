import { IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { CasaVistaDto, TagVistaDto } from '../titulares/titulares.dto';

export class CrearUnidadDto {
  @IsUUID() calleId!: string;
  /** Obligatorio en el alta manual (Q-43); la importación lo sigue aceptando vacío. */
  @IsString() @MaxLength(40) edificio!: string;
  @IsString() @MaxLength(40) interior!: string;
}

export class EditarUnidadDto {
  @IsOptional() @IsUUID() calleId?: string;
  @IsOptional() @IsString() @MaxLength(40) edificio?: string;
  @IsOptional() @IsString() @MaxLength(40) interior?: string;
}

export class UnidadCreadaDto {
  id!: string;
  clave!: string;
}

export class TitularEnUnidadDto {
  id!: string;
  nombre!: string;
  tipo!: string;
  estado!: string;
  tags!: TagVistaDto[];
}

export class UnidadFichaDto {
  id!: string;
  clave!: string;
  calle!: string;
  edificio!: string | null;
  interior!: string;
  titulares!: TitularEnUnidadDto[];
  /** Solo en una privada por casa (spec 008): lo pagado por la casa y su estado. */
  casa?: CasaVistaDto;
}
