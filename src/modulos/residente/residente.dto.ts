import { IsBoolean, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { AvisosWhatsappVistaDto, SuspendidoDto } from '../titulares/titulares.dto';

/**
 * Solo la tenencia: el residente no cambia su correo (REQ-R26) ni su celular, que es su identidad (spec 020, H4: con una
 * sesión robada se podría secuestrar la cuenta). El valor lo valida `TitularesService` como el alta.
 */
export class CompletarResidenteDto {
  @IsOptional() @IsString() @MaxLength(20) tenencia?: string;
}

export class CompletarVehiculoResidenteDto {
  @IsOptional() @IsString() @MaxLength(80) marcaModelo?: string;
  @IsOptional() @IsString() @MaxLength(20) placas?: string;
}

export class EliminarCuentaDto {
  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  contrasena!: string;
}

export class VehiculoDeTagResidenteDto {
  id!: string;
  marcaModelo!: string | null;
  placas!: string | null;
}

export class TagResidenteDto {
  id!: string;
  numero!: string;
  estadoCobranza!: 'OK' | 'AVISAR' | 'MOROSO' | 'SUSPENDER' | 'SIN_PAGO';
  /**
   * Spec 017 (D-3): etiqueta de SUSPENDER (`SUSPENDIDO` en el primer corte sin pagar, `MOROSO` desde el segundo); nulo en otro estado.
   * La etiqueta "Moroso" de la web es cualquier SUSPENDER (desde el primer corte); este `MOROSO` es solo 2 cortes o más.
   */
  suspension!: 'SUSPENDIDO' | 'MOROSO' | null;
  /** `cancelado` no se devuelve. */
  estadoAdmin!: 'activo' | 'pendiente_activar';
  /** AAAA-MM, o nulo si nunca pagó. */
  pagadoHasta!: string | null;
  /** AVISAR y OK: último día que abre sin problema (AAAA-MM-DD). */
  venceEl!: string | null;
  /** MOROSO: primer día en SUSPENDER (AAAA-MM-DD): el día 1 del mes pagado + gracia + 1, corrido D + N días (el corte; spec 007 y 017). */
  suspendeEl!: string | null;
  /**
   * Spec 019: la suspensión que pidió un supervisor; nulo si no está suspendido. Con `vigente`, el TAG no se cobra: la etiqueta es
   * "Suspendido" (manda sobre `estadoCobranza`), `suspension` y `suspendeEl` van nulos y el TAG va al final de la lista.
   */
  suspendido!: SuspendidoDto | null;
  sinCobro!: boolean;
  vehiculo!: VehiculoDeTagResidenteDto | null;
}

export class FaltanteDto {
  campo!: 'celular' | 'tenencia' | 'placas' | 'marcaModelo';
  /** Solo en `placas` y `marcaModelo`. */
  vehiculoId?: string;
  /** Cómo se llama el vehículo (marca o placas), si ya tiene alguno de los dos. */
  vehiculo?: string;
}

export class InicioDto {
  nombre!: string;
  /**
   * `pagosEnLinea` (spec 020 F2, T-2b): el portal puede ofrecer Pagar en línea (el pago en línea está encendido en el servidor y en la
   * privada). Falso: solo se paga en la caja.
   */
  privada!: { nombre: string; tieneLogo: boolean; pagosEnLinea: boolean };
  faltantes!: FaltanteDto[];
  /** Ordenados por urgencia: SUSPENDER, MOROSO, SIN_PAGO, AVISAR, OK y al final los suspendidos vigentes (spec 019); empate por número. */
  tags!: TagResidenteDto[];
}

export class PagoResidenteDto {
  /** Último mes que cubrió ese pago (AAAA-MM). */
  mes!: string;
  folio!: number;
  /** AAAA-MM-DD. */
  fecha!: string;
}

export class TagDetalleResidenteDto extends TagResidenteDto {
  /** Clave de la unidad, p. ej. `UNO-B-204`. */
  unidad!: string | null;
  /** Los 3 más recientes de tickets vigentes, sin montos. */
  ultimosPagos!: PagoResidenteDto[];
}

export class VehiculoResidenteDto {
  id!: string;
  marcaModelo!: string | null;
  placas!: string | null;
  marbete!: { folio: string } | null;
  tags!: { id: string; numero: string }[];
}

export class PerfilResidenteDto {
  nombre!: string;
  /** El de la ficha de la caja (ya no identifica la cuenta). */
  correo!: string | null;
  celular!: string | null;
  unidad!: string | null;
  tenencia!: 'propietario' | 'inquilino' | null;
  privada!: { nombre: string };
}

/** Spec 021 (AC-15): el residente acepta o retira los avisos de pago por WhatsApp desde su portal. */
export class CambiarAvisosResidenteDto {
  @IsBoolean() acepta!: boolean;
}

/** Spec 021 (AC-15): sus avisos por WhatsApp, como valen hoy (solo con el celular que tiene registrado). */
export class AvisosResidenteDto extends AvisosWhatsappVistaDto {
  /** El celular al que llegarían; nulo si no hay uno real (entonces no puede aceptar: lo captura la caja). */
  celular!: string | null;
}
