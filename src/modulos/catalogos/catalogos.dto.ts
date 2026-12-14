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
  @IsInt() @Min(1) @Max(12) anualidadMesesCobrados!: number;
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
  anualidadMesesCobrados!: number;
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
