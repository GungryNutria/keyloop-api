import { Type } from 'class-transformer';
import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsInt, IsOptional, Max, Min } from 'class-validator';

/** Una mensualidad que debe el residente: la de un TAG o la cuota de su casa (spec 008). */
export class ConceptoAdeudoDto {
  tipo!: 'mensual' | 'cuota_unidad';
  /** Solo en `mensual`. */
  tagId!: string | null;
  numero!: string | null;
  /** Solo en `cuota_unidad`: la clave de la casa (`UNO-B-204`). */
  unidad!: string | null;
  /** Primer y último mes que paga (AAAA-MM). */
  desdeMes!: string;
  hastaMes!: string;
  meses!: number;
  /** Estado de cobranza actual del TAG o la casa. MOROSO (la ventana de pago del periodo) se ve "Al corriente"; SUSPENDER, "Moroso". */
  estadoCobranza!: 'MOROSO' | 'SUSPENDER' | 'SIN_PAGO';
  /**
   * Solo en MOROSO: el último día para pagar (AAAA-MM-DD), **inclusivo**; al día siguiente pasa a SUSPENDER. Con D = 15 y N = 10 es el
   * 25 (el día anterior al `corteDelPeriodo` de la spec 017). Nulo en SUSPENDER y SIN_PAGO.
   */
  ultimoDiaPago!: string | null;
  precioUnitarioCentavos!: number;
  importeCentavos!: number;
}

/** Spec 043: un TAG o la casa que hoy no se puede pagar porque la caja revisa la anulación de su ticket. */
export class EnRevisionDto {
  numero!: string | null;
  /** La clave de la casa. */
  unidad!: string | null;
  @ApiProperty({ enum: ['ANULACION_PENDIENTE'] })
  motivo!: 'ANULACION_PENDIENTE';
}

/**
 * Lo que debe hoy (spec 020): las mensualidades vencidas o sin pagar (MOROSO, SUSPENDER y SIN_PAGO) hasta el periodo en curso, con los
 * precios vigentes de la privada; nunca anualidad. MOROSO incluye a quien debe solo el periodo en curso dentro de sus días para pagar (D1 del Chief). Los TAGs y la casa con suspensión vigente no deben (spec 019). Sin adeudo: sin conceptos y en 0.
 */
export class AdeudoResidenteDto {
  conceptos!: ConceptoAdeudoDto[];
  /** Spec 043: lo que no sale en `conceptos` ni se puede pagar mientras se resuelve una anulación. Solo aparece si hay algo. */
  enRevision?: EnRevisionDto[];
  subtotalCentavos!: number;
  ivaCentavos!: number;
  totalCentavos!: number;
}

export class ConsultaTicketsResidenteDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) pagina?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(50) tamano?: number;
}

/** Un ticket propio, sin el nombre del cajero. */
export class TicketResidenteDto {
  id!: string;
  folio!: number;
  estado!: 'vigente' | 'anulado';
  /** ISO 8601. */
  fecha!: string;
  metodo!: string;
  totalCentavos!: number;
  /** Spec 025: el cargo por servicio en línea (SPEI), aparte del total; 0 en los demás. Lo pagado fue el total más el cargo. */
  cargoServicioCentavos!: number;
  /**
   * Spec 025: con qué se pagó un ticket cobrado en línea (`tarjeta` o `spei`, el medio del pago que lo generó); nulo en los de la caja
   * (`metodo` dice cuál) y en los que no tienen pago en línea.
   */
  @ApiProperty({ enum: ['tarjeta', 'spei'], nullable: true })
  medio!: 'tarjeta' | 'spei' | null;
}

export class PaginaTicketsResidenteDto {
  /** Del más reciente al más antiguo. */
  items!: TicketResidenteDto[];
  cantidad!: number;
  pagina!: number;
  tamano!: number;
}

export class ConsultaPdfResidenteDto {
  @IsOptional() @IsIn(['80mm', 'carta']) formato?: '80mm' | 'carta';
}
