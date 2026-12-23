import { Transform } from 'class-transformer';
import { IsBoolean, IsIn, IsOptional, IsString, MaxLength, ValidateIf } from 'class-validator';

export type EstadoBusqueda = 'suspendido' | 'moroso';

export class ConsultaBusquedaDto {
  /**
   * Obligatorio salvo con `estado` (spec 017): sin texto, lista los titulares en ese estado. Un texto de menos de 2
   * caracteres (sin contar espacios) no busca: sin `estado` devuelve `[]`; con `estado`, lo mismo que sin texto.
   */
  @ValidateIf((o: ConsultaBusquedaDto) => o.estado === undefined || o.q !== undefined)
  @IsString()
  @MaxLength(100)
  q?: string;
  /**
   * Spec 017: solo titulares con al menos un TAG activo en el estado pedido. `moroso`: cualquier TAG en SUSPENDER, desde
   * el primer corte sin pagar (la etiqueta "Moroso" de la web; no es `suspension` MOROSO, que es 2 cortes o más), sin
   * suspensión vigente. `suspendido` (spec 019; antes era el alias deprecado del primer corte): TAGs con suspensión vigente
   * (`suspendido.vigente`, los suspendió un supervisor o administrador).
   * Combinable con `q`; se filtra en el servidor antes del límite de 10. Las unidades no salen con este filtro.
   */
  @IsOptional()
  @IsIn(['suspendido', 'moroso'])
  estado?: EstadoBusqueda;
  /** Incluye titulares dados de baja y TAGs cancelados (REQ-9). */
  @IsOptional()
  @Transform(({ value }) => value === 'true' || value === true)
  @IsBoolean()
  incluirBajas?: boolean;
}

export type TipoResultado = 'titular' | 'tag' | 'vehiculo' | 'unidad' | 'ticket' | 'marbete';

export class ResultadoBusquedaDto {
  tipo!: TipoResultado;
  /** Id de lo encontrado (TAG, vehículo, unidad, ticket, marbete o titular). */
  id!: string;
  titulo!: string;
  /** Qué coincidió: "TAG", "placas", "celular", "nombre", "unidad", "folio", "marbete" o "estado" (solo el filtro, sin texto). */
  coincide!: string;
  /** Coincidencia exacta de TAG o folio (REQ-38). */
  exacta!: boolean;
  /** El titular que se abre al elegir el resultado (REQ-37); nulo en unidades sin titular. */
  titularId!: string | null;
  titularNombre!: string | null;
  tipoTitular!: string | null;
  domicilio!: string | null;
  numeroDeTags!: number;
  /** TAGs activos en SUSPENDER (fuera de la carga), sin contar los suspendidos (spec 019). */
  tagsEnSuspender!: number;
  /**
   * Spec 017 (D-3): de `tagsEnSuspender`, los que llevan 2 cortes o más sin pagar (`suspension` MOROSO). Ojo: la etiqueta
   * "Moroso" de la web es cualquier corte (`tagsEnSuspender`), no este conteo.
   */
  tagsMorosos!: number;
  /** Spec 019: TAGs activos con suspensión vigente (no entran en `tagsEnSuspender` ni en `tagsMorosos`). */
  tagsSuspendidos!: number;
  /** Spec 028: el titular tiene al menos un TAG fuera de la carga solo por el switch de acceso de padres. No cambia los conteos. */
  accesoPadresSuspendido!: boolean;
}

export class RespuestaBusquedaDto {
  resultados!: ResultadoBusquedaDto[];
}
