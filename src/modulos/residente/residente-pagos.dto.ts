import { Type } from 'class-transformer';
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
  precioUnitarioCentavos!: number;
  importeCentavos!: number;
}

/**
 * Lo que debe hoy (spec 020): las mensualidades vencidas o sin pagar (MOROSO, SUSPENDER y SIN_PAGO) hasta el periodo en curso, con los
 * precios vigentes de la privada; nunca anualidad. Los TAGs y la casa con suspensión vigente no deben (spec 019). Sin adeudo: sin conceptos y en 0.
 */
export class AdeudoResidenteDto {
  conceptos!: ConceptoAdeudoDto[];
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
