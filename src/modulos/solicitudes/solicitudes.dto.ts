import { Type } from 'class-transformer';
import { IsIn, IsInt, IsObject, IsOptional, IsString, MaxLength, Max, Min } from 'class-validator';

export class SolicitarAnulacionDto {
  @IsOptional() @IsString() @MaxLength(300) motivo?: string;
}

export class RegresoDto {
  tagId!: string;
  numero!: string;
  /** Pagado hasta (AAAA-MM) al que vuelve el TAG si se anula; nulo = sin pago. */
  pagadoHasta!: string | null;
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

export class SolicitudDto {
  id!: string;
  tipo!: 'anulacion' | 'descuento_libre' | 'activacion_reposicion';
  estado!: 'pendiente' | 'aprobada' | 'rechazada';
  ticketId!: string | null;
  ticketFolio!: number | null;
  tagId!: string | null;
  tagNumero!: string | null;
  motivo!: string;
  solicitadaPor!: PersonaDto;
  resueltaPor!: PersonaDto | null;
  resueltaEn!: string | null;
  motivoRechazo!: string | null;
  creadaEn!: string;
  /** `true` si la solicitud está pendiente y el usuario de la sesión puede aprobarla o rechazarla (rol y regla de dos personas). */
  autorizable!: boolean;
}

export class ListaSolicitudesDto {
  items!: SolicitudDto[];
  /** Pendientes que puede ver el usuario (el contador de la bandeja). */
  pendientes!: number;
}
