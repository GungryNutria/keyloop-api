import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsOptional, Matches } from 'class-validator';
import { METODOS_CAJA } from '../../core/metodos-pago';
import type { MetodoCaja } from '../../core/tipos';

const MES = /^\d{4}-(0[1-9]|1[0-2])$/;
const mesFormato = { context: { mensaje: 'El mes va como AAAA-MM.' } };

/** Correr la proyección (spec 014, R-1, D-12). `todas` solo el administrador (D-11): si no, 403 `SIN_PERMISO`. */
export class CorrerProyeccionDto {
  /** `privada` (por omisión): la privada activa, con matriz. `todas`: cada privada de la sesión más el total, sin matriz (Q6). */
  @IsOptional() @IsIn(['privada', 'todas']) alcance?: 'privada' | 'todas';
}

/** Histórico de corridas por mes objetivo (R-9, D-12). Rango de hasta 36 meses; `desde` > `hasta` o más de 36: 422 `RANGO_INVALIDO`. */
export class ConsultaHistorialProyeccionesDto {
  /** Primer mes objetivo (AAAA-MM); por omisión, M − 11. */
  @IsOptional() @Matches(MES, mesFormato) desde?: string;
  /** Último mes objetivo (AAAA-MM); por omisión, M + 2. */
  @IsOptional() @Matches(MES, mesFormato) hasta?: string;
}

export class SegmentoRepartoDto {
  metodo!: 'efectivo' | 'tarjeta' | 'transferencia' | 'sin_metodo';
  /** Décimas de porcentaje (650 = 65.0 %). */
  porcentajeDecimas!: number;
  centavos!: number;
}

/** Un mes proyectado (M, M+1 o M+2) de una privada. Dinero en centavos; error y confianza en décimas (0..1000). */
export class MesProyectadoDto {
  /** Periodo (AAAA-MM), anclado al día D de la privada. */
  mes!: string;
  /** 1 = M, 2 = M+1, 3 = M+2. */
  horizonte!: number;
  /** Recaudación teórica: cohorte × importe habitual (D-3). */
  xCentavos!: number;
  /** Cobrado en caja en la ventana de M, sin IVA y neto de descuento (D-2, Q7); nulo en M+1 y M+2 ("—"). */
  yCentavos!: number | null;
  /** Pendiente teórico: la cohorte que aún no paga en la ventana (D-3); no es X − Y. */
  zCentavos!: number;
  /** Parte de Z que se espera cobrar (probable ≤ Z ≤ X). */
  probableCentavos!: number;
  /** Y + probable (D-16). No se topa en X (D-21): con adelantos o anualidades Y puede pasar de X. */
  estimadoCentavos!: number;
  rangoMinCentavos!: number;
  /** rango máximo − Y ≤ Z (D-21). */
  rangoMaxCentavos!: number;
  errorDecimas!: number;
  confianzaDecimas!: number;
  /** alta ≥ 70 %, media 40 a 69.9 %, baja < 40 % (Q3). */
  etiqueta!: 'alta' | 'media' | 'baja';
  /** Reparto de Z: transferencia 50 % fija y el resto según la mezcla (R-5, Q4); la suma es exactamente Z. */
  reparto!: SegmentoRepartoDto[];
}

export class PorcentajeMetodoDto {
  metodo!: 'efectivo' | 'tarjeta' | 'transferencia' | 'sin_metodo';
  porcentajeDecimas!: number;
}

export class MezclaProyeccionDto {
  /** `ytd`: año de la corrida; `anio_anterior`: sin YTD; `sin_historial`: 50 % transferencia y 50 % sin método (Q4). */
  fuente!: 'ytd' | 'anio_anterior' | 'sin_historial';
  porcentajes!: PorcentajeMetodoDto[];
}

/** Filas fuera de la cohorte, por motivo (R-3, D-10); informativas. */
export class ExcluidosDto {
  sacado!: number;
  cancelado!: number;
  pendiente_activar!: number;
  sin_cobro!: number;
  /** Sin pago alguno (SIN_PAGO). */
  sin_pago!: number;
  /** 2 o más periodos de atraso al inicio de M (Q1). */
  atraso_2_o_mas!: number;
  /** Spec 019: suspendidos al inicio de M. Las corridas guardadas antes de la 019 no lo traen: cuentan 0. */
  suspendido!: number;
}

export class ConteosProyeccionDto {
  /** Cohorte al corriente al inicio de M (OK). */
  alCorriente!: number;
  /** Cohorte con 1 periodo de atraso al inicio de M (AVISAR). */
  atraso!: number;
  /** Filas de la cohorte con un pago atípico (> 24 meses) alguna vez (D-25). */
  outliers!: number;
  porcentajeAlCorrienteDecimas!: number;
  porcentajeAtrasoDecimas!: number;
  porcentajeOutliersDecimas!: number;
  excluidos!: ExcluidosDto;
}

export class PGrupoDto {
  al_corriente!: number;
  atraso!: number;
}

/** Spec 025 (T-4): anualidades de residentes de los periodos M − 11 a M; en `por_unidad` siempre 0 y 0. */
export class AnualidadesProyeccionDto {
  /** Las cobradas en línea (`metodo = 'en_linea'`): siempre 12 meses, sin promo. */
  enLinea!: number;
  /** SCRUM-62: las cobradas con un método sin mes de regalo a la fecha de la corrida, en línea incluidas (12 meses). Sin promo vigente, todas. */
  sinPromo!: number;
  /** Tamaño de la muestra; 0 = sin historial: con la promo vigente se supone que todas la llevan. */
  total!: number;
}

export class ParametrosProyeccionDto {
  /** Probabilidad de pago por grupo, en décimas (D-23). */
  pGrupoDecimas!: PGrupoDto;
  /** WAPE del backtest por horizonte (M, M+1, M+2), en décimas; nulo si no hubo pruebas en ese horizonte. */
  @ApiProperty({ type: 'array', items: { type: 'number', nullable: true } })
  wapeDecimas!: (number | null)[];
  /** Orígenes del backtest; con menos de 3, e_1 = 0.5 (Q3). */
  origenes!: number;
  /** Avance del periodo M a la fecha de corrida, en décimas. */
  avanceDecimas!: number;
  /** Parte de Z de M en filas con pagos atípicos, en décimas (D-6). */
  exposicionDecimas!: number;
  /** Periodo del primer ticket de servicio (spec 015); nulo si aún no hay. */
  arranque!: string | null;
  /** Meses que cobra la anualidad con un método que acepta el mes de regalo: 11 con la promo vigente a la fecha de la corrida, 12 sin ella. */
  anualidadMesesCobrados!: number;
  /** Métodos de caja con los que aplica el mes de regalo a la fecha de la corrida; vacío si no está vigente. */
  @ApiProperty({ enum: METODOS_CAJA, isArray: true })
  metodosMesRegalo!: readonly MetodoCaja[];
  /** Spec 025: proporción de anualidades pagadas en línea, en décimas. Informativa desde el modelo 4: ya va dentro de `pAnualSinPromoDecimas`. */
  pAnualEnLineaDecimas!: number;
  /**
   * SCRUM-62 (modelo 4): proporción de anualidades pagadas con un método sin mes de regalo, en décimas. La anualidad vale
   * amc + (12 − amc)·p tarifas (amc = `anualidadMesesCobrados`).
   */
  pAnualSinPromoDecimas!: number;
  anualidades!: AnualidadesProyeccionDto;
}

/** La proyección de una privada. */
export class ProyeccionPrivadaDto {
  privadaId!: string;
  nombre!: string;
  modalidad!: 'por_tag' | 'por_unidad';
  /** Día local de la privada en que se corrió (AAAA-MM-DD). */
  fechaCorrida!: string;
  diaInicioPeriodo!: number;
  /** M (AAAA-MM). */
  mes!: string;
  /** `mensual_residente` (por TAG) o `mensual_unidad` (por casa) de la tarifa vigente. */
  tarifaMensualCentavos!: number;
  /** Versión del modelo. */
  version!: number;
  meses!: MesProyectadoDto[];
  mezcla!: MezclaProyeccionDto;
  conteos!: ConteosProyeccionDto;
  parametros!: ParametrosProyeccionDto;
}

/** Total de "Todas" por horizonte (D-9): sumas y confianza ponderada por X, con baja estricta. */
export class TotalHorizonteDto {
  horizonte!: number;
  xCentavos!: number;
  yCentavos!: number | null;
  zCentavos!: number;
  probableCentavos!: number;
  estimadoCentavos!: number;
  rangoMinCentavos!: number;
  rangoMaxCentavos!: number;
  confianzaDecimas!: number;
  etiqueta!: 'alta' | 'media' | 'baja';
  reparto!: SegmentoRepartoDto[];
}

/** Una fila de la matriz: un TAG (por TAG) o una casa (por casa, D-8) de la cohorte. */
export class FilaMatrizDto {
  /** Número de TAG, o clave de la casa en `por_unidad`. */
  clave!: string;
  /** Clave de la casa (del TAG o de su titular); nula si no tiene. */
  unidad!: string | null;
  grupo!: 'al_corriente' | 'atraso';
  /** Pagado hasta al inicio de M (D-1), AAAA-MM. */
  pagadoInicio!: string;
  /** Meses pagados en cada columna (0 si no pagó), en el orden de `columnas`. */
  meses!: number[];
}

export class MatrizProyeccionDto {
  /** Los 12 periodos de M − 11 a M (AAAA-MM). */
  columnas!: string[];
  filas!: FilaMatrizDto[];
}

/** Una privada que la corrida "Todas" dejó fuera (DV-7): no entra ni en `privadas` ni en `total`. */
export class PrivadaOmitidaDto {
  privadaId!: string;
  nombre!: string;
  /** `SIN_TARIFA`: sin tarifa vigente a la fecha de la corrida. */
  // El plugin de Swagger emite un literal único como `string` a secas: el enum se declara para que keyloop-web tipe el motivo.
  @ApiProperty({ enum: ['SIN_TARIFA'] })
  motivo!: 'SIN_TARIFA';
}

export class ProyeccionDto {
  /** Id de la corrida: con él se pide el PDF y se ubica en el histórico. */
  corridaId!: string;
  alcance!: 'privada' | 'todas';
  /** Una en `privada`; en `todas`, cada privada de la sesión por nombre. */
  privadas!: ProyeccionPrivadaDto[];
  /** Solo en `todas`. */
  total!: TotalHorizonteDto[] | null;
  /** Solo en `privada` (Q6). */
  matriz!: MatrizProyeccionDto | null;
  /** Solo en `todas` (DV-7): las privadas sin tarifa vigente, por nombre; en `privada` siempre vacío (sin tarifa es 422 `SIN_TARIFA`). */
  omitidas!: PrivadaOmitidaDto[];
  /**
   * Los supuestos de la corrida, las mismas frases y en el mismo orden que la sección "Supuestos" de su PDF, para pintarlas tal cual.
   * No incluye "Fuera de la proyección" (sale de `privadas[].conteos.excluidos`).
   */
  supuestos!: string[];
}

/** Una fila del histórico: lo proyectado en una corrida para un mes y lo cobrado en caja en ese periodo (calibración, R-9). */
export class FilaHistorialProyeccionDto {
  corridaId!: string;
  /** Día local de la corrida (AAAA-MM-DD). */
  fechaCorrida!: string;
  /** Momento de la corrida (ISO 8601). */
  corridaEn!: string;
  /** AAAA-MM. */
  mesObjetivo!: string;
  horizonte!: number;
  xCentavos!: number;
  yCentavos!: number | null;
  zCentavos!: number;
  probableCentavos!: number;
  estimadoCentavos!: number;
  rangoMinCentavos!: number;
  rangoMaxCentavos!: number;
  confianzaDecimas!: number;
  etiqueta!: 'alta' | 'media' | 'baja';
  /** Y de ese periodo calculado hoy, con el D actual; nulo si el periodo aún no empieza. */
  realCentavos!: number | null;
  /** El periodo ya terminó: `realCentavos` es definitivo. */
  periodoCerrado!: boolean;
}

export class HistorialProyeccionesDto {
  desde!: string;
  hasta!: string;
  /** Corridas más recientes primero y, dentro de una corrida, por mes. */
  filas!: FilaHistorialProyeccionDto[];
}
