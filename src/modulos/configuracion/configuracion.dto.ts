import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, IsISO8601, IsObject, IsOptional, IsString, Matches, Max, MaxLength, Min, ValidateBy, ValidateNested } from 'class-validator';
import { DENOMINACIONES } from '../../core/denominaciones';
import { MENSAJE_DIAS_PARA_PAGAR } from '../../core/estado-cobranza';
import { METODOS_CAJA } from '../../core/metodos-pago';
import type { MetodoCaja } from '../../core/tipos';
import { PiezasDto } from '../cierres/cierres.dto';

/** Los de la caja (`METODOS_CAJA`): la privada nunca configura `en_linea` (spec 020 F2). */
export type MetodoPago = MetodoCaja;

export class MetodosPagoDto {
  @IsArray()
  @ArrayMinSize(0)
  @IsIn([...METODOS_CAJA], { each: true })
  activos!: MetodoPago[];

  @IsIn([...METODOS_CAJA])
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
const DIAS_PARA_PAGAR_FUERA_DE_RANGO = { context: { mensaje: MENSAJE_DIAS_PARA_PAGAR } };
const HORA_FUERA_DE_RANGO = { context: { mensaje: 'La hora de los recordatorios va de las 6 a las 20.' } };
const DIAS_AVISO_FUERA_DE_RANGO = { context: { mensaje: 'Los días de aviso van de 0 a 15.' } };

export class EditarConfiguracionDto {
  @IsOptional() @IsInt() @Min(0) @Max(12) mesesGracia?: number;
  @IsOptional() @IsInt() @Min(0) @Max(60) diasAviso?: number;
  /** Spec 007 (R-2, D-1): día en que inicia el periodo de cobro, 1 a 28. Aplica al instante (D-2). */
  @IsOptional() @IsInt(DIA_FUERA_DE_RANGO) @Min(1, DIA_FUERA_DE_RANGO) @Max(28, DIA_FUERA_DE_RANGO) diaInicioPeriodo?: number;
  /**
   * Spec 017 (R-2, D-1, D-2): días para pagar desde el inicio del periodo; quien no está al corriente al terminar el día D + N
   * sale de la carga. 0 a 27 y, junto con el día de inicio (el que llega o el guardado), D + N ≤ 28. Aplica al instante.
   */
  @IsOptional() @IsInt(DIAS_PARA_PAGAR_FUERA_DE_RANGO) @Min(0, DIAS_PARA_PAGAR_FUERA_DE_RANGO) @Max(27, DIAS_PARA_PAGAR_FUERA_DE_RANGO) diasParaPagar?: number;
  @IsOptional() @IsIn(['carta', '80mm']) formatoTicket?: 'carta' | '80mm';
  @IsOptional() @IsString() @MaxLength(300) textoAgradecimiento?: string;
  @IsOptional() @IsString() @MaxLength(300) @TextoPublicitario() textoPublicitario?: string;
  /** Obsoleto (spec 045): los reglamentos toman el nombre de la privada. Se acepta, sin validar, y se ignora, para la web anterior. */
  @ApiPropertyOptional({ deprecated: true, type: String, nullable: true })
  @IsOptional()
  fraccionamientoNombre?: string | null;
  /** Obsoleto (spec 045): los reglamentos ya no llevan casetas ni asociación. Se acepta, sin validar, y se ignora, para la web anterior. */
  @ApiPropertyOptional({ deprecated: true, type: String, nullable: true })
  @IsOptional()
  casetaResidentes?: string | null;
  /** Obsoleto (spec 045): los reglamentos ya no llevan casetas ni asociación. Se acepta, sin validar, y se ignora, para la web anterior. */
  @ApiPropertyOptional({ deprecated: true, type: String, nullable: true })
  @IsOptional()
  casetaVisitas?: string | null;
  /** Obsoleto (spec 045): los reglamentos ya no llevan casetas ni asociación. Se acepta, sin validar, y se ignora, para la web anterior. */
  @ApiPropertyOptional({ deprecated: true, type: String, nullable: true })
  @IsOptional()
  asociacionColonos?: string | null;
  /** Obsoleto: el teléfono de emergencia del ticket va fijo (`TELEFONO_EMERGENCIA_TICKET`). Se acepta, sin validar, y se ignora, para la web anterior. */
  @ApiPropertyOptional({ deprecated: true, type: String, nullable: true })
  @IsOptional()
  telefonoEmergencia?: string | null;
  @IsOptional() @ValidateNested() @Type(() => CategoriasCargaDto) categoriasCarga?: CategoriasCargaDto;
  /** REQ-96: tope de "Vigente hasta" de un escolar, en meses (1 a 24). */
  @IsOptional() @IsInt() @Min(1) @Max(24) topeVigenciaEscolarMeses?: number;
  @IsOptional() @ValidateNested() @Type(() => MetodosPagoDto) metodosPago?: MetodosPagoDto;
  /**
   * Spec 008 (R-1, P-13, P-18): modalidad de cobro; solo el administrador. Al pasar a `por_unidad` cada casa arranca con el pagado
   * más reciente de sus TAGs residentes (la respuesta trae `inicializacionCasas`); al regresar a `por_tag` cada TAG conserva lo que tenía.
   */
  @IsOptional() @IsIn(['por_tag', 'por_unidad']) modalidadCobro?: 'por_tag' | 'por_unidad';
  /** Spec 021: recordatorios de pago por WhatsApp en esta privada. Se guardan aunque el servidor no tenga WhatsApp (`recordatoriosDisponibles`). */
  @IsOptional() @IsBoolean() recordatoriosActivos?: boolean;
  /** Hora local (6 a 20) de la corrida diaria. */
  @IsOptional() @IsInt(HORA_FUERA_DE_RANGO) @Min(6, HORA_FUERA_DE_RANGO) @Max(20, HORA_FUERA_DE_RANGO) recordatoriosHora?: number;
  /** Aviso 1: días antes del vencimiento (0 a 15). */
  @IsOptional() @IsInt(DIAS_AVISO_FUERA_DE_RANGO) @Min(0, DIAS_AVISO_FUERA_DE_RANGO) @Max(15, DIAS_AVISO_FUERA_DE_RANGO) avisoVenceDias?: number;
  /** Aviso 2 (moroso dentro del plazo). */
  @IsOptional() @IsBoolean() avisoPlazoActivo?: boolean;
  /** Aviso 2: días antes del último día para pagar (0 a 15). */
  @IsOptional() @IsInt(DIAS_AVISO_FUERA_DE_RANGO) @Min(0, DIAS_AVISO_FUERA_DE_RANGO) @Max(15, DIAS_AVISO_FUERA_DE_RANGO) avisoPlazoDias?: number;
}

/** Lo que dejó la inicialización de las casas al activar el cobro por casa (P-13). */
export class InicializacionCasasDto {
  /** Casas con TAGs cubiertos. */
  casas!: number;
  /** Casas cuyos TAGs tenían pagados distintos (arrancaron con el más reciente). */
  casasDisparejas!: number;
}

/** `GET /configuracion/modalidad/impacto`: lo que pasaría al activar el cobro por casa, sin escribir nada (P-13). */
export class ImpactoModalidadDto {
  casas!: number;
  casasDisparejas!: number;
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
  /** Días para pagar desde el inicio del periodo (spec 017): el corte es el día D + N; 0 = sin días para pagar. */
  diasParaPagar!: number;
  formatoTicket!: 'carta' | '80mm';
  textoAgradecimiento!: string | null;
  textoPublicitario!: string | null;
  /** Obsoleto (spec 045): ya no se usa ni se puede cambiar (los reglamentos toman el nombre de la privada); se conserva para no romper el contrato de la web anterior. */
  @ApiProperty({ deprecated: true, type: String, nullable: true })
  fraccionamientoNombre!: string | null;
  /** Obsoleto (spec 045): ya no se usa ni se puede cambiar; se conserva para no romper el contrato de la web anterior. */
  @ApiProperty({ deprecated: true, type: String, nullable: true })
  casetaResidentes!: string | null;
  /** Obsoleto (spec 045): ya no se usa ni se puede cambiar; se conserva para no romper el contrato de la web anterior. */
  @ApiProperty({ deprecated: true, type: String, nullable: true })
  casetaVisitas!: string | null;
  /** Obsoleto (spec 045): ya no se usa ni se puede cambiar; se conserva para no romper el contrato de la web anterior. */
  @ApiProperty({ deprecated: true, type: String, nullable: true })
  asociacionColonos!: string | null;
  /** Obsoleto: siempre el fijo del ticket (`TELEFONO_EMERGENCIA_TICKET`); se conserva para no romper el contrato de la web anterior. */
  @ApiProperty({ deprecated: true, type: String, nullable: true })
  telefonoEmergencia!: string | null;
  categoriasCarga!: Record<string, unknown>;
  topeVigenciaEscolarMeses!: number;
  metodosPago!: MetodosPagoDto;
  logo!: LogoOrigenDto;
  zonaHoraria!: string;
  /** "Hoy" en la zona de la privada (AAAA-MM-DD); en pruebas, `KEYLOOP_HOY`. La web no usa el reloj del navegador. */
  hoy!: string;
  /** Spec 008: `por_tag` (cada TAG paga) o `por_unidad` (cuota por casa). */
  modalidadCobro!: 'por_tag' | 'por_unidad';
  /** Solo en la respuesta del PATCH que activó el cobro por casa (P-13). */
  inicializacionCasas?: InicializacionCasasDto;
  /** Periodo de cobro en curso (AAAA-MM) según `hoy` y `diaInicioPeriodo`; la web lo usa en lugar del mes del navegador (spec 007, R-7). */
  periodoEnCurso!: string;
  /**
   * Día del corte del periodo en curso (AAAA-MM-DD; spec 017, D-10): el día 1 del periodo en curso + D + N, recorrido si `calendarioActivo`. Desde ese día quien no
   * pagó el periodo ya no entra en la carga al panel; la web avisa que ya se puede descargar la carga del periodo.
   */
  corteDelPeriodo!: string;
  /**
   * SCRUM-92: último día para pagar en la oficina antes de `corteDelPeriodo`: con calendario activo, ni domingo ni día `inhabil`; sin él, el día anterior al
   * corte. Puede ser anterior a hoy.
   */
  ultimoDiaPago!: string;
  /** SCRUM-92: el corte se recorre por fin de semana y días marcados (`GET /configuracion/calendario`). */
  calendarioActivo!: boolean;
  /**
   * Spec 033: la promo del porta TAG gratis aplica hoy en la privada (encendida y con `hoy` dentro de sus fechas). La caja marca desde
   * el inicio el porta TAG de cada TAG nuevo; la vista previa trae el valor al momento (`VistaPreviaDto.portaTagGratis`) y corrige a
   * una configuración vieja. La decide la API: el cobro nunca confía en lo que mande el cliente.
   */
  portaTagGratis!: boolean;
  /**
   * Métodos de pago con los que aplica hoy el porta TAG gratis (los que marcó el administrador en `GET /promos`); vacío si
   * `portaTagGratis` es falso. La caja lo cruza con el método elegido; la vista previa trae el valor ya cruzado.
   */
  @ApiProperty({ enum: METODOS_CAJA, isArray: true })
  portaTagGratisMetodos!: MetodoPago[];
  /**
   * Spec 024: métodos de pago con los que aplica hoy el mes de regalo de la anualidad (los que marcó el administrador en `GET /promos`);
   * vacío si la promo está apagada o fuera de fechas. La caja lo cruza con el método elegido; la vista previa trae el total ya cruzado.
   */
  @ApiProperty({ enum: METODOS_CAJA, isArray: true })
  mesRegaloMetodos!: MetodoPago[];
  /** Spec 021: recordatorios de pago por WhatsApp encendidos en la privada (apagados por omisión). */
  recordatoriosActivos!: boolean;
  /** Hora local (6 a 20) de la corrida diaria; 9 por omisión. */
  recordatoriosHora!: number;
  /** Aviso 1: días antes del vencimiento; 3 por omisión. */
  avisoVenceDias!: number;
  /** Aviso 2 (moroso dentro del plazo); apagado por omisión. */
  avisoPlazoActivo!: boolean;
  /** Aviso 2: días antes del último día para pagar; 2 por omisión. */
  avisoPlazoDias!: number;
  /** `false` si el servidor no tiene con qué enviar (RECORDATORIOS_MODO apagado): la configuración se guarda pero nada sale. */
  recordatoriosDisponibles!: boolean;
}

/** `PUT /configuracion/acceso-padres` (spec 028). */
export class CambiarAccesoPadresDto {
  /** `true` suspende el acceso de los padres de familia; `false` lo reabre. */
  @IsBoolean() suspendido!: boolean;
}

export class AutorAccesoPadresDto {
  id!: string;
  nombre!: string;
}

/**
 * A quiénes alcanza el switch hoy: escolares con puesto `padre de familia` o sin puesto con TAGs que la cobranza deja en la carga.
 * Con el acceso abierto son los que saldrían; suspendido, los que volverían al reabrir.
 */
export class AfectaAccesoPadresDto {
  titulares!: number;
  tags!: number;
  /** De `titulares`, los que no tienen capturado el puesto (cuentan como padres). */
  sinPuesto!: number;
}

/** Spec 028: el switch «Acceso de padres de familia» de la privada. No cambia lo pagado ni el estado de cobranza. */
export class AccesoPadresDto {
  /** `true`: los padres no entran en la carga al panel. En pantalla, «Suspendido»; `false` es «Abierto». */
  suspendido!: boolean;
  /** Instante del último cambio (ISO); con `suspendido`, desde cuándo lo está. Nulo si nunca se ha cambiado. */
  cambiadoEn!: string | null;
  cambiadoPor!: AutorAccesoPadresDto | null;
  /**
   * «Falta generar la carga»: el switch no está como en la última carga generada (sin cargas, si está suspendido). Suspender y
   * reabrir sin generar una en medio no deja nada pendiente.
   */
  cargaPendiente!: boolean;
  /** Nulo para quien no ve la carga al panel (el cajero). */
  afecta!: AfectaAccesoPadresDto | null;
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
  /** Obsoleto: el teléfono de emergencia va fijo (`TELEFONO_EMERGENCIA_TICKET`). Se acepta, sin validar, y se ignora, para la web anterior. */
  @ApiPropertyOptional({ deprecated: true, type: String, nullable: true })
  @IsOptional()
  telefonoEmergencia?: string | null;
}

/** Constante y no `-Number.MAX_SAFE_INTEGER` en línea: el plugin de @nestjs/swagger omite la propiedad (ver `cierres.dto.ts`). */
const MIN_CENTAVOS_CON_SIGNO = -Number.MAX_SAFE_INTEGER;

export class GuardarCajaInicialDto {
  /** Los billetes y monedas que hay ahora en la caja; vacío si no hay nada. */
  @IsArray() @ArrayMaxSize(DENOMINACIONES.length) @ValidateNested({ each: true }) @Type(() => PiezasDto) desglose!: PiezasDto[];
  /** La suma que vio la persona; si no es la del desglose, 422 `DESGLOSE_NO_COINCIDE`. */
  @IsInt() @Min(0) @Max(Number.MAX_SAFE_INTEGER) totalCentavos!: number;
  /** `version`, `fecha` y `netoCentavos` de la consulta con la que se contó. */
  @IsInt() @Min(0) @Max(2_147_483_647) versionVista!: number;
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { context: { mensaje: 'La fecha va como AAAA-MM-DD.' } }) @IsISO8601({ strict: true }, { context: { mensaje: 'La fecha no existe.' } })
  fechaVista!: string;
  @IsInt() @Min(MIN_CENTAVOS_CON_SIGNO) @Max(Number.MAX_SAFE_INTEGER) netoVistoCentavos!: number;
}

/** SCRUM-82: el dinero con el que empieza la caja de la privada. */
export class CajaInicialDto {
  /** `sinConfigurar`; `configurada`: se puede volver a contar; `enUso`: ya hay cortes (aunque nunca se haya configurado) y no cambia. */
  estado!: 'sinConfigurar' | 'configurada' | 'enUso';
  /** Día local desde el que cuenta la caja: el de la primera configuración o, si no se ha configurado, hoy. */
  fecha!: string;
  /** Lo que se contó la última vez; nulo si no se ha configurado, igual que `desglose` y `saldoInicialCentavos`. */
  montoCentavos!: number | null;
  @ApiProperty({ type: () => [PiezasDto], nullable: true })
  desglose!: PiezasDto[] | null;
  /** Con cuánto empezó `fecha`: lo contado − lo que ya se había movido en efectivo. Puede ser negativo. */
  @ApiProperty({ type: Number, nullable: true, description: 'Con cuánto empezó `fecha`: lo contado − lo que ya se había movido en efectivo. Puede ser negativo.' })
  saldoInicialCentavos!: number | null;
  /** 0 si no se ha configurado. */
  version!: number;
  guardadoPor!: AutorAccesoPadresDto | null;
  guardadoEn!: string | null;
  /** Efectivo cobrado − gastos − devoluciones en efectivo desde el inicio de `fecha` hasta ahora. */
  @ApiProperty({ description: 'Efectivo cobrado − gastos − devoluciones en efectivo desde el inicio de `fecha` hasta ahora. Con signo.' })
  netoCentavos!: number;
}
