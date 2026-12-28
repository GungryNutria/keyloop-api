import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, Length, Matches, Max, Min } from 'class-validator';

const FECHA = /^\d{4}-\d{2}-\d{2}$/;
const CENTAVOS_MAX = 10_000_000;

export class CrearTarifaDto {
  @IsInt() @Min(0) @Max(CENTAVOS_MAX) mensualResidente!: number;
  @IsInt() @Min(0) @Max(CENTAVOS_MAX) mensualProveedor!: number;
  @IsInt() @Min(0) @Max(CENTAVOS_MAX) mensualPersonalEspecial!: number;
  @IsInt() @Min(0) @Max(CENTAVOS_MAX) cicloEscolar!: number;
  @IsInt() @Min(0) @Max(CENTAVOS_MAX) nuevoTag!: number;
  @IsInt() @Min(0) @Max(CENTAVOS_MAX) reposicion!: number;
  @IsInt() @Min(0) @Max(CENTAVOS_MAX) portaTag!: number;
  /**
   * Obsoleto (spec 024): se acepta y se ignora mientras la web anterior siga desplegada (la anualidad cobra 12; el mes de regalo es la
   * promo de `PUT /promos/mes_regalo`). Se quita en la T-4.
   */
  @ApiPropertyOptional({ deprecated: true, minimum: 1, maximum: 12 })
  @IsOptional() @IsInt() @Min(1) @Max(12) anualidadMesesCobrados?: number;
  /** Puntos base: 1600 = 16 %. */
  @IsInt() @Min(0) @Max(10000) ivaBp!: number;
  /** Cuota mensual por casa (spec 008, R-3). Opcional: si no viene, se copia la de la tarifa vigente (0 si no hay). */
  @IsOptional() @IsInt() @Min(0) @Max(CENTAVOS_MAX) mensualUnidad?: number;

  /** Desde cuándo aplica (AAAA-MM-DD); por omisión, hoy. */
  @IsOptional()
  @Matches(FECHA, { message: 'AAAA-MM-DD' })
  vigenteDesde?: string;
}

export class TarifaDto {
  id!: string;
  vigenteDesde!: string;
  mensualResidente!: number;
  mensualProveedor!: number;
  mensualPersonalEspecial!: number;
  cicloEscolar!: number;
  nuevoTag!: number;
  reposicion!: number;
  portaTag!: number;
  /** Obsoleto (spec 024): siempre 12, para la web anterior (su formulario de precios lo exige). Se quita en la T-4; usa `GET /promos`. */
  @ApiProperty({ deprecated: true, enum: [12] })
  anualidadMesesCobrados!: 12;
  ivaBp!: number;
  /** Cuota mensual por casa (spec 008); 0 si la privada cobra por TAG. */
  mensualUnidad!: number;
}

export class CrearCicloDto {
  @IsString() @Length(1, 50) nombre!: string;
  @Matches(FECHA, { message: 'AAAA-MM-DD' }) inicio!: string;
  @Matches(FECHA, { message: 'AAAA-MM-DD' }) fin!: string;
}

export class EditarCicloDto {
  @IsOptional() @IsString() @Length(1, 50) nombre?: string;
  @IsOptional() @Matches(FECHA, { message: 'AAAA-MM-DD' }) inicio?: string;
  @IsOptional() @Matches(FECHA, { message: 'AAAA-MM-DD' }) fin?: string;
}

export class CicloDto {
  id!: string;
  nombre!: string;
  inicio!: string;
  fin!: string;
}

/** `PUT /ciclos/actual` (spec 028, S9): el fin va después del inicio. */
export class GuardarCicloDto {
  @Matches(FECHA, { message: 'AAAA-MM-DD' }) inicio!: string;
  @Matches(FECHA, { message: 'AAAA-MM-DD' }) fin!: string;
}

/** El ciclo escolar de la privada: el que contiene hoy; si no, el próximo; si no, el último (S11). */
export class CicloActualDto {
  /** Nulo si la privada no tiene ninguno. */
  ciclo!: CicloDto | null;
}

export type TipoDescuento = 'monto' | 'porcentaje';
export type AplicaA = 'mensualidades' | 'porta_tag' | 'nuevo_tag' | 'reposicion';

export class CrearDescuentoDto {
  @IsString() @Length(1, 60) nombre!: string;
  @IsIn(['monto', 'porcentaje']) tipo!: TipoDescuento;
  /** Centavos si `tipo` es `monto`; puntos base (0 a 10000) si es `porcentaje`. */
  @IsInt() @Min(0) @Max(CENTAVOS_MAX) valor!: number;
  @IsIn(['mensualidades', 'porta_tag', 'nuevo_tag', 'reposicion']) aplicaA!: AplicaA;
  @IsOptional() @IsBoolean() activo?: boolean;
}

export class EditarDescuentoDto {
  @IsOptional() @IsString() @Length(1, 60) nombre?: string;
  @IsOptional() @IsIn(['monto', 'porcentaje']) tipo?: TipoDescuento;
  @IsOptional() @IsInt() @Min(0) @Max(CENTAVOS_MAX) valor?: number;
  @IsOptional() @IsIn(['mensualidades', 'porta_tag', 'nuevo_tag', 'reposicion']) aplicaA?: AplicaA;
  @IsOptional() @IsBoolean() activo?: boolean;
}

export class DescuentoDto {
  id!: string;
  nombre!: string;
  tipo!: TipoDescuento;
  valor!: number;
  aplicaA!: AplicaA;
  activo!: boolean;
}

export class RegimenFiscalDto {
  clave!: string;
  nombre!: string;
  /** Va con un RFC de persona (13 caracteres). */
  fisica!: boolean;
  /** Va con un RFC de empresa (12 caracteres). */
  moral!: boolean;
}

export class UsoCfdiDto {
  clave!: string;
  nombre!: string;
  /** Claves de los regímenes con los que va; S01 va con todos. */
  regimenes!: string[];
}

/** Spec 044: los catálogos del SAT para capturar los datos de facturación. */
export class CatalogosFiscalesDto {
  regimenes!: RegimenFiscalDto[];
  usos!: UsoCfdiDto[];
}
