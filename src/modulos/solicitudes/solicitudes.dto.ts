import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsISO8601, IsObject, IsOptional, IsString, Matches, MaxLength, Max, Min, ValidateNested } from 'class-validator';
import { MOTIVOS_RETENIDO, type MotivoRetenido } from '../../core/reembolso';

/** Los tipos de solicitud vivos y los retirados (`activacion_reposicion` ya no se crea, pero su historia se consulta). */
export const TIPOS_SOLICITUD = ['anulacion', 'descuento_libre', 'activacion_reposicion', 'gasto_cancelacion', 'cierre_ajuste', 'suspension'] as const;

/** Spec 043: lo que se devuelve al anular un ticket. `montoCentavos` va de 0 (no se devuelve) al total del ticket; con más de 0, `metodo` es obligatorio. */
export class DevolucionDto {
  @IsInt() @Min(0) @Max(Number.MAX_SAFE_INTEGER) montoCentavos!: number;
  @IsOptional() @IsIn(['efectivo', 'transferencia']) metodo?: 'efectivo' | 'transferencia';
}

/** Spec 043: una devolución ya pedida o decidida; `metodo` es nulo si no se devuelve nada. */
export class DevolucionVistaDto {
  montoCentavos!: number;
  metodo!: 'efectivo' | 'transferencia' | null;
}

/**
 * Errores (spec 043): 422 `ANULACION_FUERA_DE_PLAZO` (más de 48 horas desde que se emitió, en todos los roles; `detalles.hasta`), 422
 * `DEVOLUCION_REQUERIDA`, 422 `DEVOLUCION_EXCEDE` (`detalles.maximoCentavos`), 422 `METODO_REQUERIDO` y, si se aplica en el momento
 * (administrador) con la caja de hoy cerrada, 409 `DIA_CERRADO`; en efectivo y sin dinero suficiente en la caja, 422 `EFECTIVO_INSUFICIENTE` (o `CAJA_SIN_CONFIGURAR`).
 */
export class SolicitarAnulacionDto {
  @IsOptional() @IsString() @MaxLength(300) motivo?: string;
  /** Obligatoria, salvo en un pago en línea (lo devuelve Openpay completo: mandarla es 422 `DEVOLUCION_NO_APLICA`) y en una entrega en $0 (spec 042: no hay qué devolver). */
  @IsOptional() @ValidateNested() @Type(() => DevolucionDto) devolucion?: DevolucionDto;
}

export class RegresoDto {
  tagId!: string;
  numero!: string;
  /** Pagado hasta (AAAA-MM) al que vuelve el TAG si se anula; nulo = sin pago (y, en `se_cancela`, no aplica). */
  pagadoHasta!: string | null;
  /**
   * Qué le pasa al TAG al anular el ticket (003/REQ-29): `regresa_pagado` solo regresa el pagado hasta; `se_cancela`, un TAG que
   * este ticket dio de alta (nuevo o de reposición), pasa a CANCELADO; `vuelve_a_estado`, el TAG que se repuso, vuelve al estado
   * administrativo que tenía antes de la reposición (y a su pagado hasta); `no_regresa` (spec 041), el TAG que se
   * repuso ya se devolvió, se bloqueó o es de otra persona: se queda cancelado y la persona no recupera ese TAG.
   */
  efecto!: 'regresa_pagado' | 'se_cancela' | 'vuelve_a_estado' | 'no_regresa';
  /**
   * El estado administrativo en que queda el TAG (`cancelado` en `se_cancela` y en `no_regresa`; en `vuelve_a_estado`, `activo` o, si estaba
   * sacado al reponerse, `cancelado` con motivo `sacado`: spec 017, D-6); nulo en `regresa_pagado`.
   */
  estadoAdminNuevo!: 'activo' | 'cancelado' | null;
  /**
   * Spec 036: `suspendido_desde` (AAAA-MM, S0) que recupera el TAG si el ticket lo había reactivado al cobrar; nulo en los demás casos
   * (también si el TAG se canceló después del cobro, o ya volvió a suspenderse: manda lo más nuevo, anular no lo pisa y `pagadoHasta` es el de antes de cobrar, el mes anterior al que cobró el ticket).
   * Con `suspendidoDesde`, `pagadoHasta` es el que tenía suspendido, no el recalculado con el que se cobró.
   */
  suspendidoDesde!: string | null;
}

/** Spec 036: lo que recupera la casa al anular un ticket con su cuota (también si la cuota reactivó la casa); `regresoCasa` es nulo si el ticket no cobra cuota. */
export class RegresoCasaDto {
  unidadId!: string;
  clave!: string;
  /** Pagado hasta (AAAA-MM) al que vuelve la casa; con `suspendidoDesde`, el que tenía suspendida. Nulo = sin pago. */
  pagadoHasta!: string | null;
  /** S0 que recupera la casa si la cuota la había reactivado y no se ha vuelto a suspender; nulo si no (una suspensión más nueva no se pisa). */
  suspendidoDesde!: string | null;
}

export class SolicitudCreadaDto {
  solicitudId!: string;
  /** Qué le pasa a cada TAG al anular; si `estado` es `aprobada`, es lo que ya se aplicó. */
  regresos!: RegresoDto[];
  /** Spec 036: la casa de la cuota del ticket (null sin cuota); sus TAGs cubiertos van en `regresos`. */
  regresoCasa!: RegresoCasaDto | null;
  /**
   * Spec 035: `aprobada` si quien la pidió es administrador (la anulación ya se aplicó, en esta misma llamada: el ticket quedó `anulado`);
   * `pendiente` en los demás roles (el ticket sigue vigente hasta que otra persona la autorice).
   */
  estado!: 'pendiente' | 'aprobada';
}

/** Spec 035: la vista previa de la anulación (`GET /tickets/:id/regresos`): lo mismo que `regresos` de `solicitar-anulacion`, sin escribir nada. */
export class RegresosAnulacionDto {
  regresos!: RegresoDto[];
  /** Spec 036: lo que recupera la casa de la cuota del ticket; null si no cobra cuota. */
  regresoCasa!: RegresoCasaDto | null;
}

export class RechazarDto {
  @IsOptional() @IsString() @MaxLength(300) motivo?: string;
  /** Autorización en el momento con las credenciales del autorizador: llega en la fase E3. */
  @IsOptional() @IsObject() credenciales?: object;
}

/**
 * Spec 019: la decisión del reembolso al aprobar una `suspension`. `montoCentavos` + `metodo` son la parte de CAJA: 0 = sin reembolso en
 * caja; > 0 exige `metodo` y no puede pasar de `sugerido.cajaCentavos` (422 `REEMBOLSO_EXCEDE`). `enLineaCentavos` es la parte que vuelve
 * a la tarjeta por Openpay (T-0 019): obligatoria si `sugerido.enLineaCentavos` > 0 (422 `REEMBOLSO_REQUERIDO`; 0 = no devolverla), no
 * puede pasar de él (422 `REEMBOLSO_EXCEDE` con `detalles.parte = 'en_linea'`) y, si es menor, se reparte entre los cargos del último mes
 * hacia atrás. `sugeridoCentavos` es el total que vio quien aprueba (`sugerido.centavos`): si al aprobar ya es otro (se cobró o se anuló un
 * ticket mientras tanto), 409 `SUGERIDO_CAMBIO` con el nuevo en `detalles`.
 */
export class ReembolsoAprobarDto {
  @IsInt() @Min(0) @Max(Number.MAX_SAFE_INTEGER) montoCentavos!: number;
  @IsOptional() @IsIn(['efectivo', 'transferencia']) metodo?: 'efectivo' | 'transferencia';
  @IsInt() @Min(0) @Max(Number.MAX_SAFE_INTEGER) sugeridoCentavos!: number;
  @IsOptional() @IsInt() @Min(0) @Max(Number.MAX_SAFE_INTEGER) enLineaCentavos?: number;
}

export class AprobarDto {
  @IsOptional() @IsObject() credenciales?: object;
  /**
   * Solo en `suspension` (spec 019; en otro tipo, 400). Sin él se aprueba sin reembolso solo si el sugerido es 0; con sugerido > 0 es
   * 422 `REEMBOLSO_REQUERIDO` (hay que decidir: el monto, o 0). Un reembolso en un día con la caja ya cerrada es 409 `DIA_CERRADO`;
   * en efectivo y sin dinero suficiente en la caja, 422 `EFECTIVO_INSUFICIENTE` (o `CAJA_SIN_CONFIGURAR`) y la solicitud sigue pendiente (SCRUM-79).
   */
  @IsOptional() @ValidateNested() @Type(() => ReembolsoAprobarDto) reembolso?: ReembolsoAprobarDto;
  /**
   * Solo en `anulacion` (spec 043; en otro tipo, 400): corrige lo que se pidió devolver, y vale esto. Sin él vale lo pedido; en una solicitud de
   * antes de la 043, que no lo trae, es 422 `DEVOLUCION_REQUERIDA`. Aprobar no vence. Con dinero y la caja de hoy cerrada, 409 `DIA_CERRADO`;
   * en efectivo y sin dinero suficiente en la caja, 422 `EFECTIVO_INSUFICIENTE` (o `CAJA_SIN_CONFIGURAR`) y la solicitud sigue pendiente (SCRUM-79).
   */
  @IsOptional() @ValidateNested() @Type(() => DevolucionDto) devolucion?: DevolucionDto;
}

export class SolicitarSuspensionDto {
  /** La justificación (obligatoria: 422 `MOTIVO_REQUERIDO`). */
  @IsOptional() @IsString() @MaxLength(300) motivo?: string;
  /**
   * Spec 035: solo lo manda un administrador, cuya solicitud se aprueba en el mismo momento; es la decisión del reembolso, igual que la de
   * `POST /solicitudes/:id/aprobar` (`GET /tags|unidades/:id/reembolso-sugerido` da el sugerido que se manda en `sugeridoCentavos`). Con
   * sugerido > 0 y sin él, 422 `REEMBOLSO_REQUERIDO`, sin dejar nada. De un supervisor o un cajero: 400 `VALIDACION`.
   */
  @IsOptional() @ValidateNested() @Type(() => ReembolsoAprobarDto) reembolso?: ReembolsoAprobarDto;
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
  /** El método del ticket: lo pagado `en_linea` vuelve a la tarjeta (parte en línea); lo demás sale de la caja. */
  metodo!: 'efectivo' | 'tarjeta' | 'transferencia' | 'en_linea';
  /**
   * Solo en `en_linea`: el cargo tiene un contracargo, un reembolso fuera de keyloop o una devolución retenida, así que esta parte no se
   * devuelve por el sistema (vale 0; se resuelve fuera). Siempre `false` en los demás métodos.
   */
  retenido!: boolean;
  /**
   * Por qué está retenido (el primero que aplique): `contracargo`, `reembolsado_fuera` (reembolso fuera de keyloop), `devolucion_retenida`
   * (una devolución previa del cargo quedó retenida) o `pago_no_aplicado`; nulo si no está retenido.
   */
  @ApiProperty({ enum: MOTIVOS_RETENIDO, nullable: true, type: String })
  motivoRetenido!: MotivoRetenido | null;
}

/** Spec 019: el reembolso que sugiere el sistema; es el tope de lo que se puede devolver. */
export class SugeridoReembolsoDto {
  /** Meses no usados (H, P], AAAA-MM; nulos si no hay (el mes en curso cuenta como usado). */
  desde!: string | null;
  hasta!: string | null;
  meses!: number;
  /** Meses no usados sin ticket en Keyloop (p. ej. importados): valen 0 y se arreglan fuera del sistema. */
  mesesSinTicket!: number;
  /** El total: `cajaCentavos` + `enLineaCentavos` (el que se manda como `reembolso.sugeridoCentavos`). */
  centavos!: number;
  /** Lo que sale de la caja: los meses pagados en efectivo, tarjeta o transferencia (tope de `reembolso.montoCentavos`). */
  cajaCentavos!: number;
  /**
   * Lo que vuelve a la tarjeta por Openpay: los meses pagados en línea, con tope por cargo (lo cobrado menos lo ya devuelto) y sin la
   * parte retenida (tope de `reembolso.enLineaCentavos`).
   */
  enLineaCentavos!: number;
  desglose!: DesgloseReembolsoDto[];
}

/** T-0 019: una devolución a la tarjeta por Openpay registrada al aprobar una `suspension` (el barrido hace el `/refund`). */
export class DevolucionEnLineaSolicitudDto {
  id!: string;
  pagoId!: string;
  ticketId!: string;
  /** El folio del ticket en línea del que sale la devolución (nulo si la base no lo da: nunca se inventa un 0). */
  ticketFolio!: number | null;
  montoCentavos!: number;
  /** El tope de ese cargo al aprobar. */
  sugeridoCentavos!: number;
  /** `pendiente` (el barrido aún no hace el `/refund`), `hecha` o `retenida` (contracargo o algo que no cuadra en Openpay: se resuelve fuera). */
  estado!: 'pendiente' | 'hecha' | 'retenida';
  /** En `retenida`: `CONTRACARGO`, `REEMBOLSADO_FUERA` o `REEMBOLSO_FALLIDO` (un 2.º parcial fallido). */
  motivo!: string | null;
  /** ISO 8601. */
  en!: string;
  /** ISO 8601; nulo si no está hecha. */
  hechaEn!: string | null;
}

export class SuspensionSolicitadaDto {
  solicitudId!: string;
  sugerido!: SugeridoReembolsoDto;
  /** Spec 035: `aprobada` si la pidió un administrador (el TAG o la casa ya quedaron suspendidos, con su reembolso); `pendiente` en los demás roles. */
  estado!: 'pendiente' | 'aprobada';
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

/** Spec 053: las piezas que un ajuste suma (positivas) o quita (negativas) de una denominación. */
export class PiezasAjusteSolicitudDto {
  denominacionCentavos!: number;
  cantidad!: number;
}

/** Spec 011 (API-4): el cierre de una solicitud `cierre_ajuste`. */
export class CierreAjusteSolicitudDto {
  cierreId!: string;
  cierreFecha!: string;
  saldoCalculadoCentavos!: number;
  /** Spec 057: lo que se corrigió del cierre, con signo; 0 si nada. El saldo que quedaría es calculado + corrección + ajuste. */
  correccionCentavos!: number;
  /** El ajuste acumulado que quedaría al autorizarla (saldo correcto − saldo calculado), no un incremento sobre el ajuste anterior. */
  ajusteCentavos!: number;
  /** Spec 053: ese ajuste por billetes y monedas (con signo); solo si el cierre tiene desglose. */
  ajusteDesglose?: PiezasAjusteSolicitudDto[];
  /** SCRUM-91: lo que metió (+) o quitó (−) esta solicitud: es lo que se muestra. */
  @ApiProperty({ description: 'Lo que metió (+) o quitó (−) esta solicitud, no el acumulado; 0 si solo cambió unas piezas por otras. Nulo si se pidió antes de guardarse este dato.' })
  movimientoCentavos!: number | null;
  /** Las piezas de ese movimiento. */
  @ApiProperty({ description: 'Las piezas de ese movimiento, con signo. Nulo en los mismos casos y en un cierre sin desglose.' })
  movimientoDesglose!: PiezasAjusteSolicitudDto[] | null;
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
  /** Solo en una `suspension` aprobada con reembolso EN CAJA; nulo si se aprobó sin él y en los demás tipos. */
  reembolso!: ReembolsoSolicitudDto | null;
  /** Solo en una `suspension` aprobada: las devoluciones a la tarjeta (T-0 019), una por cargo; `[]` si no hubo y en los demás tipos. */
  devolucionesEnLinea!: DevolucionEnLineaSolicitudDto[];
  /** Solo en `anulacion` (spec 043): lo que pidió devolver quien la solicitó; nulo en las de antes y en un pago en línea. */
  devolucionPedida!: DevolucionVistaDto | null;
  /** Solo en una `anulacion` aprobada (spec 043): lo que se devolvió, que pudo corregir quien aprobó; nulo en las de antes y en un pago en línea. */
  devolucionAprobada!: DevolucionVistaDto | null;
  /** En `suspension`, la justificación. */
  motivo!: string;
  solicitadaPor!: PersonaDto;
  resueltaPor!: PersonaDto | null;
  resueltaEn!: string | null;
  motivoRechazo!: string | null;
  creadaEn!: string;
  /** Solo en anulaciones pendientes: qué le pasa a cada TAG si se aprueba, igual que en `solicitar-anulacion` y por número de TAG; si no, `[]` (también si otro ticket posterior la bloquea). */
  regresos!: RegresoDto[];
  /** Spec 036: como `regresos`, la casa de la cuota en una anulación pendiente; null en los demás tipos o sin cuota. */
  regresoCasa!: RegresoCasaDto | null;
  /** `true` si la solicitud está pendiente y el usuario de la sesión puede aprobarla o rechazarla (rol y regla de dos personas). */
  autorizable!: boolean;
  /**
   * Spec 035 (R3): «aprobada automáticamente (administrador)»: está aprobada y la resolvió quien la pidió. Se deriva, no se guarda (antes de
   * la 035 un CHECK lo impedía): una pendiente vieja que el administrador aprueba a mano lleva la misma marca (la bitácora las distingue).
   */
  autoaprobada!: boolean;
  /** El total del ticket de la solicitud (anulación o descuento), en centavos; nulo si no hay ticket. Para el Historial, sin pedir cada ticket. */
  ticketTotalCentavos!: number | null;
}

/** Spec 035 (R6): el Historial de las resueltas de la privada. `desde` y `hasta` son días locales de la privada sobre `resueltaEn`. */
export class ConsultaHistorialDto {
  @IsOptional() @IsIn(TIPOS_SOLICITUD) tipo?: string;
  @IsOptional() @IsIn(['aprobada', 'rechazada']) resultado?: string;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/, { context: { mensaje: 'La fecha va como AAAA-MM-DD.' } }) @IsISO8601({ strict: true }, { context: { mensaje: 'La fecha no existe.' } })
  desde?: string;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/, { context: { mensaje: 'La fecha va como AAAA-MM-DD.' } }) @IsISO8601({ strict: true }, { context: { mensaje: 'La fecha no existe.' } })
  hasta?: string;
  /** `true`: solo las aprobadas automáticamente; `false`: todas las demás. */
  @IsOptional() @IsIn(['true', 'false']) autoaprobada?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) pagina?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) tamano?: number;
}

export class HistorialSolicitudesDto {
  /** Por `resueltaEn` descendente. */
  items!: SolicitudDto[];
  /** Cuántas cumplen los filtros (no solo las de esta página). */
  total!: number;
  pagina!: number;
  tamano!: number;
}

export class ListaSolicitudesDto {
  items!: SolicitudDto[];
  /** Pendientes que puede ver el usuario (el contador de la bandeja). */
  pendientes!: number;
}
