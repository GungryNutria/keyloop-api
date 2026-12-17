import { Type } from 'class-transformer';
import { IsDateString, IsInt, IsOptional, IsString, Max, Min } from 'class-validator';

export class ConsultaBitacoraDto {
  @IsOptional()
  @IsString()
  entidad?: string;

  @IsOptional()
  @IsString()
  entidadId?: string;

  @IsOptional()
  @IsDateString()
  desde?: string;

  @IsOptional()
  @IsDateString()
  hasta?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  pagina?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  tamano?: number;
}

export class EntradaBitacoraDto {
  id!: number;
  en!: string;
  /** Nulo cuando el autor es una cuenta de residente (app) o el sistema. */
  usuarioId!: string | null;
  /** `sistema`: lo escribió una migración (spec 017, p. ej. SACAR → Cancelado); entonces `usuarioId` es nulo. */
  autor!: 'usuario' | 'residente' | 'sistema';
  autorizoId!: string | null;
  privadaId!: string | null;
  entidad!: string;
  entidadId!: string;
  accion!: string;
  antes!: unknown;
  despues!: unknown;
  motivo!: string | null;
}

export class PaginaBitacoraDto {
  items!: EntradaBitacoraDto[];
  total!: number;
  pagina!: number;
  tamano!: number;
}
