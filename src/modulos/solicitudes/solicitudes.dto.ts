import { Type } from 'class-transformer';
import { IsIn, IsInt, IsObject, IsOptional, IsString, MaxLength, Max, Min } from 'class-validator';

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

export class AprobarDto {
  @IsOptional() @IsObject() credenciales?: object;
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
  tipo!: 'anulacion' | 'descuento_libre' | 'activacion_reposicion' | 'gasto_cancelacion' | 'cierre_ajuste';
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
