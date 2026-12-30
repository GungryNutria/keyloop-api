import { IsBoolean, IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength } from 'class-validator';
import { CasaVistaDto, TagVistaDto } from '../titulares/titulares.dto';

/** Spec 058: cada nivel lleva el id de la lista o un nombre nuevo, no los dos. Colonia y edificio, solo si la calle los usa. */
export class CrearUnidadDto {
  @IsOptional() @IsUUID() coloniaId?: string;
  @IsOptional() @IsString() @MaxLength(80) colonia?: string;
  @IsOptional() @IsUUID() calleId?: string;
  /** Una calle nueva recibe su clave corta del servidor. */
  @IsOptional() @IsString() @MaxLength(80) calle?: string;
  @IsOptional() @IsUUID() edificioId?: string;
  /** Obligatorio en el alta manual (Q-43) salvo en una calle sin edificios; la importación lo sigue aceptando vacío. */
  @IsOptional() @IsString() @MaxLength(40) edificio?: string;
  @IsString() @MaxLength(40) interior!: string;
  /** Spec 058 (E4): casa suelta en una calle que tiene edificios. Solo el administrador (403) y sin `edificio` ni `edificioId` (400). */
  @IsOptional() @IsBoolean() sinEdificio?: boolean;
}

export class EditarUnidadDto {
  @IsOptional() @IsUUID() calleId?: string;
  @IsOptional() @IsUUID() edificioId?: string;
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

/**
 * Spec 019: suspender o reanudar una casa en una privada por casa (en una por TAG: 422 `SUSPENDER_POR_TAG`). Igual que en el TAG:
 * se suspende en el momento (`desde`, si viene, solo el periodo en curso; otro valor es 400), motivo obligatorio (422
 * `MOTIVO_REQUERIDO`) y al reanudar se cobra desde el periodo en curso conservando el adeudo previo. La suspensión se espeja en los
 * TAGs que cubre la casa. Desde el T-0 complementario, `suspender` aquí es 422 `SUSPENDER_CON_SOLICITUD`: se pide en
 * `POST /unidades/{id}/solicitar-suspension` y se aplica al aprobarla.
 */
export class CambiarEstadoUnidadDto {
  @IsIn(['suspender', 'reanudar']) accion!: 'suspender' | 'reanudar';
  @IsOptional() @IsString() @MaxLength(300) motivo?: string;
  @IsOptional() @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, { message: 'AAAA-MM' }) desde?: string;
}
