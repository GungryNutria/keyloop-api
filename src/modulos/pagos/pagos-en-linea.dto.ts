import { ApiProperty } from '@nestjs/swagger';

/**
 * El cuerpo del Pagar (spec 020 F2): vacío a propósito. El monto, los meses y el titular los decide el servidor (lo mismo que la caja y el
 * aviso, `borradorAPagar` + `vistaPrevia`); cualquier campo (`totalCentavos`, `titularId`…) responde 400 VALIDACION.
 */
export class CrearPagoEnLineaDto {}

/** Un pago en línea del residente. */
export class PagoEnLineaDto {
  id!: string;
  /**
   * `creando` (todavía sin cargo en la pasarela), `pendiente` (esperando el pago en el formulario de Openpay), `expirado` (pasó su
   * vigencia sin cobro), `aplicado` (cobrado y con ticket), `por_reembolsar` y `reembolsado` (el dinero llegó pero el pago ya no aplicaba),
   * `rechazado`.
   */
  @ApiProperty({ enum: ['creando', 'pendiente', 'expirado', 'aplicado', 'por_reembolsar', 'reembolsado', 'rechazado'] })
  estado!: 'creando' | 'pendiente' | 'expirado' | 'aplicado' | 'por_reembolsar' | 'reembolsado' | 'rechazado';
  /** El total congelado al crear el pago: lo que cobra la pasarela. */
  totalCentavos!: number;
  /**
   * El formulario de pago de Openpay (`https:` y el host de Openpay del ambiente). Solo mientras el pago está `pendiente` y vigente; si no,
   * nulo. La web navega solo a una URL así (S4).
   */
  url!: string | null;
  /** ISO 8601: hasta cuándo se puede pagar este intento (30 min). */
  expiraEn!: string;
  /** El ticket que generó (solo `aplicado`, o `por_reembolsar` tras anularlo). */
  ticketId!: string | null;
}
