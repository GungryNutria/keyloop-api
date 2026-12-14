import { Type } from 'class-transformer';
import { ArrayMinSize, IsArray, IsIn, IsInt, IsObject, IsOptional, IsString, Matches, Max, MaxLength, Min, ValidateBy, ValidateIf, ValidateNested } from 'class-validator';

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

/** UX-T4: el espacio publicitario cabe en el rollo como máximo en 6 renglones de 40 caracteres. */
export const RENGLONES_PUBLICIDAD = 6;
export const CARACTERES_PUBLICIDAD = 40;
const SALTO = /\r?\n/;
/** La fuente del ticket es Latin-1: acentos y ñ sí; emojis, € y otros alfabetos saldrían rotos en el PDF. */
const LATIN1 = /^[\x20-\x7E\xA0-\xFF\r\n]*$/;
const publicidadValida = (v: unknown): boolean =>
  v === null || v === undefined || (typeof v === 'string' && LATIN1.test(v) && v.trim().split(SALTO).length <= RENGLONES_PUBLICIDAD && v.split(SALTO).every((l) => l.trim().length <= CARACTERES_PUBLICIDAD));
export const TextoPublicitario = () =>
  ValidateBy({ name: 'textoPublicitario', validator: { validate: publicidadValida, defaultMessage: () => `textoPublicitario admite hasta ${RENGLONES_PUBLICIDAD} renglones de ${CARACTERES_PUBLICIDAD} caracteres, solo letras, números y signos del alfabeto latino (sin emojis ni símbolos como €)` } });

const DIA_FUERA_DE_RANGO = { context: { mensaje: 'El día de inicio del periodo va del 1 al 28.' } };

export class EditarConfiguracionDto {
  @IsOptional() @IsInt() @Min(0) @Max(12) mesesGracia?: number;
  @IsOptional() @IsInt() @Min(0) @Max(60) diasAviso?: number;
  /** Spec 007 (R-2, D-1): día en que inicia el periodo de cobro, 1 a 28. Aplica al instante (D-2). */
  @IsOptional() @IsInt(DIA_FUERA_DE_RANGO) @Min(1, DIA_FUERA_DE_RANGO) @Max(28, DIA_FUERA_DE_RANGO) diaInicioPeriodo?: number;
  @IsOptional() @IsIn(['carta', '80mm']) formatoTicket?: 'carta' | '80mm';
  @IsOptional() @IsString() @MaxLength(300) textoAgradecimiento?: string;
  @IsOptional() @IsString() @MaxLength(300) @TextoPublicitario() textoPublicitario?: string;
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
  /** Día (1 a 28) en que inicia el periodo de cobro; el periodo lleva el nombre del mes en que empieza (spec 007). */
  diaInicioPeriodo!: number;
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
  /** Periodo de cobro en curso (AAAA-MM) según `hoy` y `diaInicioPeriodo`; la web lo usa en lugar del mes del navegador (spec 007, R-7). */
  periodoEnCurso!: string;
}

export class ConsultaLogoDto {
  @IsIn(['color', 'mono']) variante!: 'color' | 'mono';
}

export class AmbitoLogoDto {
  @IsIn(['empresa', 'privada']) ambito!: 'empresa' | 'privada';
}

/** Cuerpo de `POST /configuracion/ticket/vista-previa`: lo que no viene sale como está guardado; `null` o `''` lo quita. */
export class VistaPreviaTicketDto {
  @IsOptional() @IsString() @MaxLength(300) @TextoPublicitario() textoPublicitario?: string | null;
  @ValidateIf((o: VistaPreviaTicketDto) => o.telefonoEmergencia !== undefined && o.telefonoEmergencia !== null && o.telefonoEmergencia !== '')
  @Matches(/^\d{10}$/, { message: 'telefonoEmergencia debe tener 10 dígitos' })
  telefonoEmergencia?: string | null;
}
