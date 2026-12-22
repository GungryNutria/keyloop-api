import { ApiProperty } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsDefined, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import {
  CLAVE_RASTREO, ESTADOS_DEVOLUCION, ESTADOS_PAGO, FORMAS_DEVOLUCION, MEDIOS_PAGO, TIPOS_ALERTA_PAGO, type EstadoDevolucion, type EstadoPago, type FormaDevolucion, type MedioPago,
  type TipoAlertaPago,
} from '../../core/pago-en-linea';

const DIA = /^\d{4}-\d{2}-\d{2}$/;

/** `GET /pagos-en-linea` (spec 020 F2, T-4): filtros de la lista del panel. */
export class ConsultaPagosEnLineaDto {
  /** Una privada de la sesión; por omisión, todas las privadas de la sesión. Una privada fuera de la sesión: 403 `SIN_PERMISO`. */
  @IsOptional() @IsUUID() privadaId?: string;

  @IsOptional()
  @IsIn(ESTADOS_PAGO)
  @ApiProperty({ required: false, enum: ESTADOS_PAGO })
  estado?: EstadoPago;

  /** Día local de la privada de cada pago (AAAA-MM-DD), por `creadoEn`, inclusive. */
  @IsOptional() @Matches(DIA, { context: { mensaje: 'Usa el formato AAAA-MM-DD.' } }) desde?: string;

  /** Día local de la privada de cada pago (AAAA-MM-DD), por `creadoEn`, inclusive. */
  @IsOptional() @Matches(DIA, { context: { mensaje: 'Usa el formato AAAA-MM-DD.' } }) hasta?: string;

  /** «Con alerta»: solo los pagos con al menos una alerta abierta (`true`) o sin ninguna abierta (`false`). */
  @IsOptional()
  @Transform(({ value }) => (value === 'true' || value === true ? true : value === 'false' || value === false ? false : value))
  @IsBoolean()
  conAlerta?: boolean;

  @IsOptional() @Type(() => Number) @IsInt() @Min(1) pagina?: number;

  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) tamano?: number;
}

/** `POST /pagos-en-linea/alertas/:id/resolver`. */
export class ResolverAlertaDto {
  /** Qué se hizo (p. ej. «Se devolvió por transferencia», «Contracargo aceptado, se anuló el ticket»). Obligatorio, de 3 a 500 caracteres. */
  @IsDefined()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(3, { context: { mensaje: 'Escribe qué se hizo (al menos 3 caracteres).' } })
  @MaxLength(500)
  motivo!: string;
}

/**
 * `POST /pagos-en-linea/:id/devolucion-manual` (spec 025, T-3; Q-4): la oficina ya transfirió a la CLABE que le dio el residente por
 * teléfono y registra la transferencia. La CLABE del residente no se manda ni se guarda.
 */
export class DevolucionManualDto {
  /** La clave de rastreo de la transferencia SPEI de la devolución: alfanumérica, de 1 a 30 caracteres. */
  @IsDefined()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Matches(CLAVE_RASTREO, { context: { mensaje: 'La clave de rastreo es de 1 a 30 letras o números, sin espacios ni signos.' } })
  @ApiProperty({ pattern: CLAVE_RASTREO.source, minLength: 1, maxLength: 30 })
  claveRastreo!: string;

  /**
   * Solo para una devolución por suspensión (019) sobre un cargo SPEI: su id (`PagoPanelDto.devoluciones[].id`, forma `manual`). Sin él se
   * registra la devolución del pago entero (`por_reembolsar`).
   */
  @IsOptional() @IsUUID() devolucionId?: string;
}

/** Respuesta de `POST /pagos-en-linea/:id/devolucion-manual`. */
export class DevolucionManualRespuestaDto {
  pagoId!: string;
  /** La devolución por suspensión que se registró; nula si fue la del pago entero. */
  devolucionId!: string | null;
  /** Lo que se devolvió (el `aDevolverCentavos` del pago o el monto aprobado de la devolución); nulo si no se sabe lo que llegó. */
  montoCentavos!: number | null;
  claveRastreo!: string;
  /** ISO 8601: cuándo se registró (el día del reporte 012 para una devolución por suspensión). */
  registradaEn!: string;
  usuarioId!: string;
  /** Las alertas `DEVOLUCION_MANUAL` que se cerraron. */
  alertasResueltas!: string[];
}

/** `PUT /pagos-en-linea/activacion` (solo administrador). */
export class ActivacionPagosEnLineaDto {
  /** Enciende (`true`) o apaga (`false`) el Pagar del portal en la privada activa (piloto, Q7). Apagarla nunca corta las confirmaciones (S1). */
  @IsDefined() @IsBoolean() activo!: boolean;

  /** Opcional: queda en la bitácora. */
  @IsOptional() @IsString() @MaxLength(500) motivo?: string;
}

/** Quién y cómo resolvió una alerta. */
export class ResolucionAlertaDto {
  /** ISO 8601. */
  en!: string;
  usuarioId!: string;
  usuarioNombre!: string;
  motivo!: string;
}

/** Una alerta de un pago en línea. Nunca le llega al residente. */
export class AlertaPagoDto {
  id!: string;
  pagoId!: string;
  privadaId!: string;
  /**
   * `MONTO_DISTINTO` / `CARGO_DISTINTO` (lo cobrado no corresponde; se reembolsa solo), `REEMBOLSO_FALLIDO` (3 intentos o más),
   * `REEMBOLSADO_FUERA` (S25: pago aplicado reembolsado en el dashboard de Openpay; el ticket sigue vigente), `CONTRACARGO` (el ticket sigue
   * vigente), `SIN_CONCILIAR` (más de 48 h sin moverse en `creando`, `pendiente` o `por_reembolsar`), `ATORADO` (el barrido no pudo
   * conciliarlo por un error que no es de negocio), `TICKET_ANULADO` (la oficina anuló su ticket y se reembolsa), `DEVOLUCION_MANUAL`
   * (spec 025, T-3: un SPEI que se devuelve a mano; variante vacía, el pago entero; `devolucion:<id>`, una devolución por suspensión; se
   * cierra con `POST /pagos-en-linea/:id/devolucion-manual`).
   */
  @ApiProperty({ enum: TIPOS_ALERTA_PAGO })
  tipo!: TipoAlertaPago;
  /** `CONTRACARGO`: el estado del cargo (`chargeback_pending`…) o el tipo del webhook (`chargeback.created`…); `CARGO_DISTINTO`: `id` si Openpay devolvió otro cargo. Nula en los demás. */
  variante!: string | null;
  /** Datos de la alerta: códigos, estados, montos en centavos e ids (`cargoId`, `ticketId`, `intentos`, `error`…). Nunca datos de la tarjeta ni personales. */
  @ApiProperty({ type: 'object', additionalProperties: true })
  detalle!: Record<string, unknown>;
  /** ISO 8601. */
  creadaEn!: string;
  /** Nula mientras siga abierta. */
  resolucion!: ResolucionAlertaDto | null;
}

/** El ticket que generó un pago en línea. */
export class TicketPagoPanelDto {
  id!: string;
  folio!: number;
  @ApiProperty({ enum: ['vigente', 'anulado'] })
  estado!: 'vigente' | 'anulado';
}

/** El reembolso de un pago en línea (o sus intentos). */
export class ReembolsoPagoPanelDto {
  intentos!: number;
  /** El último error de Openpay (`402 (openpay 4001)`, `timeout`…); nulo si no ha fallado o ya salió. */
  error!: string | null;
  /** ISO 8601; nulo si no se ha reembolsado. */
  reembolsadoEn!: string | null;
}

/** T-0 019: una devolución parcial a la tarjeta por suspensión, sobre este pago. */
export class DevolucionPagoPanelDto {
  id!: string;
  /** Spec 025, T-3: `openpay` (el barrido hace el `/refund` a la tarjeta) o `manual` (cargo SPEI: la oficina transfiere y registra la clave de rastreo). */
  @ApiProperty({ enum: FORMAS_DEVOLUCION })
  forma!: FormaDevolucion;
  /** Spec 025, T-3: la clave de rastreo de una `manual` ya `hecha`; nula en las demás. */
  claveRastreo!: string | null;
  /** La solicitud de suspensión que la aprobó. */
  solicitudId!: string;
  /** El ticket en línea del que sale (el del pago) y su folio (nulo si la base no lo da: nunca se inventa un 0). */
  ticketId!: string;
  ticketFolio!: number | null;
  montoCentavos!: number;
  /** `pendiente` (el barrido aún no hace el `/refund`), `hecha` o `retenida` (contracargo o algo que no cuadra: se resuelve fuera). */
  @ApiProperty({ enum: ESTADOS_DEVOLUCION })
  estado!: EstadoDevolucion;
  /** En `retenida`: `CONTRACARGO`, `REEMBOLSADO_FUERA` o `REEMBOLSO_FALLIDO` (un 2.º parcial fallido); nulo en los demás. */
  motivo!: string | null;
  /** Intentos fallidos del `/refund` y el último error de Openpay (`402 (openpay 4001)`, `timeout`…). */
  intentos!: number;
  error!: string | null;
  /** ISO 8601: cuándo se aprobó. */
  creadaEn!: string;
  /** ISO 8601; nulo si no está hecha. */
  hechaEn!: string | null;
}

/** Un pago en línea en el panel. Sin datos de la tarjeta, sin IP, sin correo ni la URL del formulario. */
export class PagoPanelDto {
  id!: string;
  privadaId!: string;
  privadaNombre!: string;
  titularId!: string;
  titularNombre!: string;
  /** La clave de la casa si el pago lleva la cuota de la casa (cobro por casa). */
  unidadClave!: string | null;
  @ApiProperty({ enum: ESTADOS_PAGO })
  estado!: EstadoPago;
  /** ISO 8601: desde cuándo está en ese estado. */
  estadoDesde!: string;
  totalCentavos!: number;
  /** AAAA-MM: el periodo que vencía cuando se creó. */
  periodo!: string;
  /** El id del cargo en Openpay (para buscarlo en su dashboard); nulo si nunca llegó a Openpay. */
  cargoId!: string | null;
  /** Spec 025, T-3: `spei` (transferencia) o `tarjeta` (F2). */
  @ApiProperty({ enum: MEDIOS_PAGO })
  medio!: MedioPago;
  /** Spec 025, T-3: la referencia SPEI completa (la que dicta el residente al llamar); nula con tarjeta o si nunca hubo cargo. */
  referencia!: string | null;
  /** Spec 025, T-3: el cargo por servicio en línea ($6.00 en SPEI; 0 con tarjeta), aparte de `totalCentavos`. */
  cargoServicioCentavos!: number;
  /** Spec 025, T-3: ISO 8601, hasta cuándo se podía pagar el intento (24 h en SPEI, 30 min con tarjeta). */
  expiraEn!: string;
  /** Spec 025, T-3: lo que llegó de un SPEI (el importe del cargo al confirmarlo); nulo si no ha llegado o con tarjeta. */
  recibidoCentavos!: number | null;
  /**
   * Spec 025, T-3: lo que hay que devolver a mano de un SPEI `por_reembolsar` (o lo que se devolvió, ya `reembolsado`): con
   * `MONTO_DISTINTO` lo que llegó; con `PAGO_YA_NO_APLICA` o `TICKET_ANULADO`, el total más los $6. Nulo con tarjeta o en otro estado. Lo
   * de una devolución por suspensión es su `montoCentavos` (sin los $6).
   */
  aDevolverCentavos!: number | null;
  /**
   * Spec 025, T-3: el celular del titular, para pedirle la CLABE por teléfono. Solo mientras hay una devolución manual pendiente (SPEI
   * `por_reembolsar` o con una devolución por suspensión `manual` pendiente); nulo en los demás o si no tiene.
   */
  titularCelular!: string | null;
  /** Spec 025, T-3: la clave de rastreo de la devolución manual del pago, ya `reembolsado`; nula si no. */
  claveRastreo!: string | null;
  /** El motivo interno, tal cual: `PAGO_YA_NO_APLICA:<codigo>`, `MONTO_DISTINTO`, `CARGO_DISTINTO`, `REEMBOLSADO_FUERA`, `SIN_CARGO`, `TICKET_ANULADO`, `PASARELA:<detalle>`. */
  motivo!: string | null;
  ticket!: TicketPagoPanelDto | null;
  reembolso!: ReembolsoPagoPanelDto;
  /** ISO 8601. */
  creadoEn!: string;
  /** ISO 8601. */
  actualizadoEn!: string;
  /** Todas las alertas del pago (abiertas y resueltas), de la más reciente a la más vieja. */
  alertas!: AlertaPagoDto[];
  /** T-0 019: sus devoluciones a la tarjeta por suspensión, de la más vieja a la más reciente; `[]` si no tiene. */
  devoluciones!: DevolucionPagoPanelDto[];
}

/** El latido del barrido (S19). */
export class EstadoBarridoDto {
  /** ISO 8601: la última corrida completa; nula si nunca ha corrido. */
  ultimaCorridaEn!: string | null;
  /**
   * Alerta «Barrido caído»: `PAGOS_EN_LINEA_MODO` no está apagado y no hay corrida completa en los últimos `umbralMin` minutos (o nunca).
   * Se resuelve sola cuando vuelve a correr.
   */
  atrasado!: boolean;
  umbralMin!: number;
}

/** Una privada de la sesión con su interruptor del pago en línea. */
export class PrivadaPagosEnLineaDto {
  privadaId!: string;
  nombre!: string;
  /** El Pagar del portal está encendido en la privada (`PUT /pagos-en-linea/activacion`). */
  activo!: boolean;
}

/** `GET /pagos-en-linea`: la lista «Pagos en línea» del panel (supervisor y administrador). */
export class ListaPagosEnLineaDto {
  barrido!: EstadoBarridoDto;
  /** Si el servidor ofrece el Pagar (modo activo y términos publicados). Si es falso, encender una privada no muestra el botón. */
  pagarDisponible!: boolean;
  /** Las privadas de la sesión (o la del filtro), por nombre. */
  privadas!: PrivadaPagosEnLineaDto[];
  /** Alertas abiertas en las privadas consultadas, sin importar los demás filtros (para el aviso del menú). */
  alertasAbiertas!: number;
  items!: PagoPanelDto[];
  total!: number;
  pagina!: number;
  tamano!: number;
}

/** Respuesta de `PUT /pagos-en-linea/activacion`. */
export class ActivacionPagosEnLineaRespuestaDto {
  privadaId!: string;
  activo!: boolean;
  /** Ver `ListaPagosEnLineaDto.pagarDisponible`. */
  pagarDisponible!: boolean;
}
