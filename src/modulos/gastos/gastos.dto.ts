import { IsIn, IsInt, IsISO8601, IsOptional, IsString, Matches, Max, MaxLength } from 'class-validator';
import { PersonaDto } from '../solicitudes/solicitudes.dto';

/**
 * Alta de un gasto (spec 010, R-3). Siempre efectivo: no hay `metodo` y mandarlo da 400 (`forbidNonWhitelisted`).
 * Un monto ≤ 0 o un concepto vacío pasan la forma y dan 422 (`MONTO_INVALIDO`, `CONCEPTO_REQUERIDO`).
 */
export class CrearGastoDto {
  /** Centavos enteros; debe ser > 0 (si no, 422 `MONTO_INVALIDO`). */
  @IsInt() @Max(Number.MAX_SAFE_INTEGER) montoCentavos!: number;
  /** Texto libre, hasta 120 caracteres (D-2); vacío o solo espacios da 422 `CONCEPTO_REQUERIDO`. */
  @IsString() @MaxLength(120) concepto!: string;
  /** Quién autorizó el gasto, como texto libre (Q2), hasta 80 caracteres; vacío se guarda como nulo. */
  @IsOptional() @IsString() @MaxLength(80) autorizo?: string;
}

export class ConsultaGastosDto {
  /** Día local de la privada (AAAA-MM-DD); por omisión, hoy en su zona horaria. */
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/, { context: { mensaje: 'La fecha va como AAAA-MM-DD.' } }) @IsISO8601({ strict: true }, { context: { mensaje: 'La fecha no existe.' } })
  dia?: string;
  @IsOptional() @IsIn(['registrado', 'cancelado']) estado?: string;
}

export class SolicitarCancelacionGastoDto {
  /** Obligatorio (si falta o va vacío, 422 `MOTIVO_REQUERIDO`), hasta 300 caracteres (D-2). */
  @IsOptional() @IsString() @MaxLength(300) motivo?: string;
}

export class CancelacionSolicitadaDto {
  solicitudId!: string;
  /** Spec 035: `aprobada` si la pidió un administrador (el gasto ya quedó `cancelado`, en esta llamada); `pendiente` en los demás roles. */
  estado!: 'pendiente' | 'aprobada';
}

export class CancelacionGastoDto {
  en!: string;
  /** Quien solicitó la cancelación. */
  solicitadaPor!: PersonaDto;
  /** Quien aprobó la solicitud. */
  autorizoPor!: PersonaDto;
  motivo!: string;
}

export class GastoDto {
  id!: string;
  /** Consecutivo por privada, desde 1; se conserva al cancelar. */
  folio!: number;
  montoCentavos!: number;
  concepto!: string;
  autorizo!: string | null;
  estado!: 'registrado' | 'cancelado';
  registradoPor!: PersonaDto;
  creadoEn!: string;
  /** Nulo mientras el gasto esté `registrado`. */
  cancelacion!: CancelacionGastoDto | null;
  /** La solicitud de cancelación pendiente, si hay una; nulo si no. */
  solicitudCancelacionId!: string | null;
}

export class ListaGastosDto {
  /** El día local consultado (AAAA-MM-DD). */
  dia!: string;
  /** Suma de los gastos `registrado` de `items` (un cancelado no cuenta, R-5). */
  totalCentavos!: number;
  /** Por folio. El cajero solo ve los suyos (Q4). */
  items!: GastoDto[];
}
