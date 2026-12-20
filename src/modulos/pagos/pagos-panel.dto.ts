import { ApiProperty } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsDefined, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { ESTADOS_DEVOLUCION, ESTADOS_PAGO, TIPOS_ALERTA_PAGO, type EstadoDevolucion, type EstadoPago, type TipoAlertaPago } from '../../core/pago-en-linea';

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
   * conciliarlo por un error que no es de negocio), `TICKET_ANULADO` (la oficina anuló su ticket y se reembolsa).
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
