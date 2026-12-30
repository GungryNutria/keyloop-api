import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import type { TipoTitularDto } from './titulares.dto';

export type EstadoTitular = 'moroso' | 'suspendido' | 'sin_pagos' | 'al_corriente' | 'sin_tag';

export class ConsultaTitularesDto {
  /** Lo mismo que se escribe en `GET /busqueda` y encuentra a los mismos titulares; con menos de 2 caracteres no busca. */
  @IsOptional() @IsString() @MaxLength(100) q?: string;
  /** Titulares con al menos un TAG activo en ese estado, como el filtro de `GET /busqueda`: quien tiene de los dos sale en los dos. */
  @IsOptional() @IsIn(['moroso', 'suspendido']) estado?: 'moroso' | 'suspendido';
  @IsOptional() @IsIn(['residente', 'proveedor', 'escolar', 'visita_programada', 'personal_especial']) tipo?: TipoTitularDto;
  /** Por omisión, `nombre`. `estado` va de moroso a sin TAG. Empates, por id; sin unidad, siempre al final. */
  @IsOptional() @IsIn(['nombre', 'unidad', 'estado']) orden?: 'nombre' | 'unidad' | 'estado';
  @IsOptional() @IsIn(['asc', 'desc']) direccion?: 'asc' | 'desc';
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(1_000_000) pagina?: number;
  /** Por omisión, 25. */
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(50) tamano?: number;
}

/** Spec 056 (AC-3): nada más estos campos. No lleva celular, correo, alumno, nota, placas, pagado hasta, adeudos ni por qué coincidió. */
export class TitularFilaDto {
  id!: string;
  nombre!: string;
  tipo!: TipoTitularDto;
  /** La clave de su unidad (`UNO-A-101`); nula si no tiene. */
  unidad!: string | null;
  /** Los números de sus primeros 2 TAGs sin cancelar; los demás, en `tagsTotal`. */
  tags!: string[];
  /** Sin los cancelados (el `numeroDeTags` de `GET /busqueda`). */
  tagsTotal!: number;
  tagsActivos!: number;
  /** Activos con cualquier corte vencido: es el `tagsEnSuspender` de `GET /busqueda`, no su `tagsMorosos`. */
  tagsMorosos!: number;
  /** Activos con suspensión vigente (spec 019). */
  tagsSuspendidos!: number;
  /** Spec 028: al menos un TAG está fuera de la carga solo por el switch de acceso de padres. */
  accesoPadresSuspendido!: boolean;
  /** El peor de sus TAGs activos: moroso, suspendido, sin pagos o al corriente. `sin_tag` si no tiene ninguno activo. */
  estado!: EstadoTitular;
}

export class PaginaTitularesDto {
  items!: TitularFilaDto[];
  /** Con todos los filtros. */
  total!: number;
  /** Cuántos saldrían con `estado=moroso`: con `q` y `tipo`, sin el `estado` pedido. */
  morosos!: number;
  /** Cuántos saldrían con `estado=suspendido`: con `q` y `tipo`, sin el `estado` pedido. */
  suspendidos!: number;
  pagina!: number;
  tamano!: number;
}
