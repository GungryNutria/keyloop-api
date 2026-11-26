import { Type } from 'class-transformer';
import { ArrayMinSize, IsArray, IsIn, IsInt, IsObject, IsOptional, IsString, Max, MaxLength, Min, ValidateNested } from 'class-validator';

export type MetodoPago = 'efectivo' | 'tarjeta' | 'transferencia';

export class MetodosPagoDto {
  @IsArray()
  @ArrayMinSize(0)
  @IsIn(['efectivo', 'tarjeta', 'transferencia'], { each: true })
  activos!: MetodoPago[];

  @IsIn(['efectivo', 'tarjeta', 'transferencia'])
  porOmision!: MetodoPago;
}

/** Categorías de la carga al panel por tipo de titular (REQ-69); solo se mandan las que cambian. */
export class CategoriasCargaDto {
  @IsOptional() @IsObject() organizacion?: Record<string, string>;
  @IsOptional() @IsObject() nombre?: Record<string, string>;
}

export class EditarConfiguracionDto {
  @IsOptional() @IsInt() @Min(0) @Max(12) mesesGracia?: number;
  @IsOptional() @IsInt() @Min(0) @Max(60) diasAviso?: number;
  @IsOptional() @IsIn(['carta', '80mm']) formatoTicket?: 'carta' | '80mm';
  @IsOptional() @IsString() @MaxLength(300) textoAgradecimiento?: string;
  @IsOptional() @IsString() @MaxLength(300) textoPublicitario?: string;
  @IsOptional() @ValidateNested() @Type(() => CategoriasCargaDto) categoriasCarga?: CategoriasCargaDto;
  /** REQ-96: tope de "Vigente hasta" de un escolar, en meses (1 a 24). */
  @IsOptional() @IsInt() @Min(1) @Max(24) topeVigenciaEscolarMeses?: number;
  @IsOptional() @ValidateNested() @Type(() => MetodosPagoDto) metodosPago?: MetodosPagoDto;
}

export class ConfiguracionDto {
  privadaId!: string;
  nombre!: string;
  mesesGracia!: number;
  diasAviso!: number;
  formatoTicket!: 'carta' | '80mm';
  textoAgradecimiento!: string | null;
  textoPublicitario!: string | null;
  categoriasCarga!: Record<string, unknown>;
  topeVigenciaEscolarMeses!: number;
  metodosPago!: MetodosPagoDto;
}

export class ConsultaLogoDto {
  @IsIn(['color', 'mono']) variante!: 'color' | 'mono';
}

export class AmbitoLogoDto {
  @IsIn(['empresa', 'privada']) ambito!: 'empresa' | 'privada';
}
