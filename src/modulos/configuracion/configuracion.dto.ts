import { Type } from 'class-transformer';
import { ArrayMinSize, IsArray, IsIn, IsInt, IsObject, IsOptional, IsString, Matches, Max, MaxLength, Min, ValidateIf, ValidateNested } from 'class-validator';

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
  /** REQ-34: 10 dígitos; `null` o `''` lo vacía (no se imprime). */
  @ValidateIf((o: EditarConfiguracionDto) => o.telefonoEmergencia !== undefined && o.telefonoEmergencia !== null && o.telefonoEmergencia !== '')
  @Matches(/^\d{10}$/, { message: 'telefonoEmergencia debe tener 10 dígitos' })
  telefonoEmergencia?: string | null;
  @IsOptional() @ValidateNested() @Type(() => CategoriasCargaDto) categoriasCarga?: CategoriasCargaDto;
  /** REQ-96: tope de "Vigente hasta" de un escolar, en meses (1 a 24). */
  @IsOptional() @IsInt() @Min(1) @Max(24) topeVigenciaEscolarMeses?: number;
  @IsOptional() @ValidateNested() @Type(() => MetodosPagoDto) metodosPago?: MetodosPagoDto;
}

export class LogoOrigenDto {
  /** De dónde sale el logo que se usa en esta privada: el suyo, el de la empresa o ninguno. */
  origen!: 'privada' | 'empresa' | null;
}

export class ConfiguracionDto {
  privadaId!: string;
  nombre!: string;
  mesesGracia!: number;
  diasAviso!: number;
  formatoTicket!: 'carta' | '80mm';
  textoAgradecimiento!: string | null;
  textoPublicitario!: string | null;
  telefonoEmergencia!: string | null;
  categoriasCarga!: Record<string, unknown>;
  topeVigenciaEscolarMeses!: number;
  metodosPago!: MetodosPagoDto;
  logo!: LogoOrigenDto;
  zonaHoraria!: string;
  /** "Hoy" en la zona de la privada (AAAA-MM-DD); en pruebas, `KEYLOOP_HOY`. La web no usa el reloj del navegador. */
  hoy!: string;
}

export class ConsultaLogoDto {
  @IsIn(['color', 'mono']) variante!: 'color' | 'mono';
}

export class AmbitoLogoDto {
  @IsIn(['empresa', 'privada']) ambito!: 'empresa' | 'privada';
}
