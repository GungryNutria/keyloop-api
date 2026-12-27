import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Matches, MaxLength, Min } from 'class-validator';
import { ESTADOS_FACTURA } from '../../core/datos-fiscales';
import { DatosFiscalesDto } from '../titulares/titulares.dto';

export type EstadoFacturaDto = 'pendiente' | 'hecha' | 'rechazada' | 'cancelada' | 'por_cancelar';

export class FiltroFacturasDto {
  /** `por_atender` (por omisión): pendiente y por cancelar, las más antiguas primero. Con otro estado o `todas`, las más recientes primero. */
  @IsOptional() @IsIn(['por_atender', 'todas', ...ESTADOS_FACTURA]) estado?: 'por_atender' | 'todas' | 'pendiente' | 'hecha' | 'rechazada' | 'cancelada' | 'por_cancelar';
  /** AAAA-MM en que se pidió (el del ticket), en la zona de la privada. Sin él, todos los meses. */
  @IsOptional() @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, { message: 'AAAA-MM' }) mes?: string;
}

/** 25 por página. */
export class ConsultaFacturasDto extends FiltroFacturasDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) pagina?: number;
}

export class FacturaHechaDto {
  /** Con o sin guiones. 400 `VALIDACION` si no son sus 32 letras y números; 409 `FOLIO_FISCAL_REPETIDO` (`detalles.folio`: el ticket que ya lo tiene). */
  @IsString() @MaxLength(60) folioFiscal!: string;
}

export class RechazarFacturaDto {
  /** Obligatorio (422 `MOTIVO_REQUERIDO`). El cobro no cambia. */
  @IsOptional() @IsString() @MaxLength(300) motivo?: string;
}

export class TicketDeFacturaDto {
  id!: string;
  folio!: number;
  estado!: string;
  metodo!: string;
}

export class TitularDeFacturaDto {
  id!: string;
  nombre!: string;
  tipo!: string;
}

export class PersonaFacturaDto {
  id!: string;
  nombre!: string;
}

/** Una solicitud de factura: los datos y los importes son los del momento del cobro. */
export class FacturaDto {
  id!: string;
  estado!: 'pendiente' | 'hecha' | 'rechazada' | 'cancelada' | 'por_cancelar';
  solicitadaEn!: string;
  ticket!: TicketDeFacturaDto;
  titular!: TitularDeFacturaDto;
  datosFiscales!: DatosFiscalesDto;
  subtotalCentavos!: number;
  ivaCentavos!: number;
  totalCentavos!: number;
  folioFiscal!: string | null;
  /** Por qué se rechazó; nulo en los demás estados. */
  motivo!: string | null;
  atendidaEn!: string | null;
  /** Quien la marcó hecha, la rechazó o la canceló ante el SAT; nulo si nadie la ha atendido. */
  atendidaPor!: PersonaFacturaDto | null;
}

export class ListaFacturasDto {
  items!: FacturaDto[];
  total!: number;
  pagina!: number;
  tamano!: number;
  /** Pendientes y por cancelar de la privada, sin importar los filtros. */
  porAtender!: number;
}

export class PorAtenderDto {
  porAtender!: number;
}
