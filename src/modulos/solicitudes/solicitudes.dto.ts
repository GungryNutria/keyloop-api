import { Type } from 'class-transformer';
import { IsIn, IsInt, IsObject, IsOptional, IsString, MaxLength, Max, Min, ValidateNested } from 'class-validator';

export class SolicitarAnulacionDto {
  @IsOptional() @IsString() @MaxLength(300) motivo?: string;
}

export class RegresoDto {
  tagId!: string;
  numero!: string;
  /** Pagado hasta (AAAA-MM) al que vuelve el TAG si se anula; nulo = sin pago (y, en `se_cancela`, no aplica). */
  pagadoHasta!: string | null;
  /**
   * Qué le pasa al TAG al anular el ticket (003/REQ-29): `regresa_pagado` solo regresa el pagado hasta; `se_cancela`, un TAG que
   * este ticket dio de alta (nuevo o de reposición), pasa a CANCELADO; `vuelve_a_estado`, el TAG que se repuso, vuelve al estado
   * administrativo que tenía antes de la reposición (y a su pagado hasta).
   */
  efecto!: 'regresa_pagado' | 'se_cancela' | 'vuelve_a_estado';
  /**
   * El estado administrativo en que queda el TAG (`cancelado` en `se_cancela`; en `vuelve_a_estado`, `activo` o, si estaba
   * sacado al reponerse, `cancelado` con motivo `sacado`: spec 017, D-6); nulo en `regresa_pagado`.
   */
  estadoAdminNuevo!: 'activo' | 'cancelado' | null;
}

export class SolicitudCreadaDto {
  solicitudId!: string;
  regresos!: RegresoDto[];
}

export class RechazarDto {
  @IsOptional() @IsString() @MaxLength(300) motivo?: string;
  /** Autorización en el momento con las credenciales del autorizador: llega en la fase E3. */
  @IsOptional() @IsObject() credenciales?: object;
}

/**
 * Spec 019: la decisión del reembolso al aprobar una `suspension`. `montoCentavos` 0 = aprobar sin reembolso (negarlo); > 0 exige
 * `metodo` y no puede pasar de `sugeridoCentavos` (422 `REEMBOLSO_EXCEDE`). `sugeridoCentavos` es el que vio quien aprueba: si al
 * aprobar ya es otro (se cobró o se anuló un ticket mientras tanto), 409 `SUGERIDO_CAMBIO` con el nuevo en `detalles`.
 */
export class ReembolsoAprobarDto {
  @IsInt() @Min(0) @Max(Number.MAX_SAFE_INTEGER) montoCentavos!: number;
  @IsOptional() @IsIn(['efectivo', 'transferencia']) metodo?: 'efectivo' | 'transferencia';
  @IsInt() @Min(0) @Max(Number.MAX_SAFE_INTEGER) sugeridoCentavos!: number;
}

export class AprobarDto {
  @IsOptional() @IsObject() credenciales?: object;
  /**
   * Solo en `suspension` (spec 019; en otro tipo, 400). Sin él se aprueba sin reembolso solo si el sugerido es 0; con sugerido > 0 es
   * 422 `REEMBOLSO_REQUERIDO` (hay que decidir: el monto, o 0). Un reembolso en un día con la caja ya cerrada es 409 `DIA_CERRADO`.
   */
  @IsOptional() @ValidateNested() @Type(() => ReembolsoAprobarDto) reembolso?: ReembolsoAprobarDto;
}

export class SolicitarSuspensionDto {
  /** La justificación (obligatoria: 422 `MOTIVO_REQUERIDO`). */
  @IsOptional() @IsString() @MaxLength(300) motivo?: string;
}

/** Spec 019: un tramo de meses no usados que sale de un mismo renglón de ticket. */
export class DesgloseReembolsoDto {
  ticketId!: string;
  folio!: number | null;
  /** Cuándo se cobró el ticket (ISO 8601). */
  en!: string;
  tipo!: 'mensual' | 'anual' | 'ciclo' | 'cuota_unidad';
  /** AAAA-MM */
  desde!: string;
  /** AAAA-MM */
  hasta!: string;
  meses!: number;
  /** Lo pagado por mes en ese renglón: neto de descuento, con IVA si lo cobró, redondeado hacia abajo. */
  porMesCentavos!: number;
  subtotalCentavos!: number;
}

/** Spec 019: el reembolso que sugiere el sistema; es el tope de lo que se puede devolver. */
export class SugeridoReembolsoDto {
  /** Meses no usados (H, P], AAAA-MM; nulos si no hay (el mes en curso cuenta como usado). */
  desde!: string | null;
  hasta!: string | null;
  meses!: number;
  /** Meses no usados sin ticket en Keyloop (p. ej. importados): valen 0 y se arreglan fuera del sistema. */
  mesesSinTicket!: number;
  centavos!: number;
  desglose!: DesgloseReembolsoDto[];
}

export class SuspensionSolicitadaDto {
  solicitudId!: string;
  sugerido!: SugeridoReembolsoDto;
}

/** Spec 019: qué se suspende al aprobar una solicitud `suspension`. */
export class SuspensionSolicitudDto {
  objetivo!: 'tag' | 'casa';
  tagId!: string | null;
  tagNumero!: string | null;
  unidadId!: string | null;
  unidadClave!: string | null;
  /** El titular del TAG; nulo en una casa. */
  titularId!: string | null;
  titularNombre!: string | null;
  /** AAAA-MM; nulo si nunca pagó. */
  pagadoHasta!: string | null;
  /** H, AAAA-MM: el periodo en curso, que cuenta como usado. */
  periodoEnCurso!: string;
  /** Solo en pendientes: el sugerido de este momento (el que se manda como `reembolso.sugeridoCentavos`); nulo en las resueltas. */
  sugerido!: SugeridoReembolsoDto | null;
}

/** Spec 019: el reembolso registrado al aprobar una `suspension`. */
export class ReembolsoSolicitudDto {
  id!: string;
  montoCentavos!: number;
  sugeridoCentavos!: number;
  metodo!: 'efectivo' | 'transferencia';
  ticketIds!: string[];
  /** AAAA-MM */
  desde!: string;
  /** AAAA-MM */
  hasta!: string;
  meses!: number;
  en!: string;
}

export class ConsultaSolicitudesDto {
  @IsOptional() @IsIn(['pendiente', 'aprobada', 'rechazada']) estado?: string;
  @IsOptional() @IsIn(['true', 'false']) mias?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) pagina?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) tamano?: number;
}

export class PersonaDto {
  id!: string;
  nombre!: string;
}

export class DescuentoTagSolicitudDto {
  tagId!: string;
  numero!: string;
  montoCentavos!: number;
}

export class DescuentoSolicitudDto {
  alcance!: 'total' | 'tags';
  /** Vacío con `alcance: total`. */
  tags!: DescuentoTagSolicitudDto[];
}

/** Spec 010: el gasto de una solicitud `gasto_cancelacion`. */
export class GastoSolicitudDto {
  id!: string;
  folio!: number;
  montoCentavos!: number;
  concepto!: string;
  estado!: 'registrado' | 'cancelado';
}

/** Spec 011 (API-4): el cierre de una solicitud `cierre_ajuste`. */
export class CierreAjusteSolicitudDto {
  cierreId!: string;
  cierreFecha!: string;
  saldoCalculadoCentavos!: number;
  /** El ajuste acumulado que quedaría al autorizarla (saldo correcto − saldo calculado), no un incremento sobre el ajuste anterior. */
  ajusteCentavos!: number;
}

export class SolicitudDto {
  id!: string;
  tipo!: 'anulacion' | 'descuento_libre' | 'activacion_reposicion' | 'gasto_cancelacion' | 'cierre_ajuste' | 'suspension';
  estado!: 'pendiente' | 'aprobada' | 'rechazada';
  ticketId!: string | null;
  ticketFolio!: number | null;
  /** Estado del ticket (`vigente`, `anulado`, …); un descuento sigue pendiente aunque su ticket se anule (spec 006, R-5). */
  ticketEstado!: string | null;
  tagId!: string | null;
  tagNumero!: string | null;
  /** En `descuento_libre`: el monto descontado, en centavos; en `cierre_ajuste`, el ajuste acumulado (igual que `cierreAjuste.ajusteCentavos`). */
  montoCentavos!: number | null;
  /** Solo en `descuento_libre`: alcance y, si es por TAG, cuánto se descontó a cada uno. */
  descuento!: DescuentoSolicitudDto | null;
  /** Solo en `gasto_cancelacion` (spec 010): el gasto que se cancela al aprobar; nulo en los demás tipos. */
  gasto!: GastoSolicitudDto | null;
  /** Solo en `cierre_ajuste` (spec 011): el cierre y el ajuste; nulo en los demás tipos. */
  cierreAjuste!: CierreAjusteSolicitudDto | null;
  /** Solo en `suspension` (spec 019): el TAG o la casa y, si está pendiente, el reembolso sugerido; nulo en los demás tipos. */
  suspension!: SuspensionSolicitudDto | null;
  /** Solo en una `suspension` aprobada con reembolso; nulo si se aprobó sin reembolso y en los demás tipos. */
  reembolso!: ReembolsoSolicitudDto | null;
  /** En `suspension`, la justificación. */
  motivo!: string;
  solicitadaPor!: PersonaDto;
  resueltaPor!: PersonaDto | null;
  resueltaEn!: string | null;
  motivoRechazo!: string | null;
  creadaEn!: string;
  /** Solo en anulaciones pendientes: qué le pasa a cada TAG si se aprueba, igual que en `solicitar-anulacion` y por número de TAG; si no, `[]` (también si otro ticket posterior la bloquea). */
  regresos!: RegresoDto[];
  /** `true` si la solicitud está pendiente y el usuario de la sesión puede aprobarla o rechazarla (rol y regla de dos personas). */
  autorizable!: boolean;
}

export class ListaSolicitudesDto {
  items!: SolicitudDto[];
  /** Pendientes que puede ver el usuario (el contador de la bandeja). */
  pendientes!: number;
}
