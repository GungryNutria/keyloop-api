import { Type } from 'class-transformer';
import { IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min, ValidateNested } from 'class-validator';

export type TipoTitularDto = 'residente' | 'proveedor' | 'escolar' | 'visita_programada' | 'personal_especial';
export type AccionTag = 'sacar' | 'reintegrar' | 'cancelar' | 'activar';

export class VehiculoNuevoDto {
  @IsOptional() @IsString() @MaxLength(80) marcaModelo?: string;
  @IsOptional() @IsString() @MaxLength(20) placas?: string;
}

export class TagNuevoDto {
  @IsString() numero!: string;
  /** Posición del vehículo en `vehiculos` del mismo alta. */
  @IsOptional() vehiculoIndice?: number;
  /** Un vehículo que el titular ya tiene (solo al agregar TAGs a un titular existente); excluyente con `vehiculoIndice`. */
  @IsOptional() @IsUUID() vehiculoId?: string;
}

export class CrearTitularDto {
  @IsIn(['residente', 'proveedor', 'escolar', 'visita_programada', 'personal_especial']) tipo!: TipoTitularDto;
  @IsString() @MaxLength(120) nombre!: string;
  @IsOptional() @IsString() celular?: string;
  @IsOptional() @IsString() correo?: string;
  @IsOptional() @IsUUID() unidadId?: string;
  @IsOptional() @IsString() tenencia?: string;
  @IsOptional() @IsString() @MaxLength(120) razonSocial?: string;
  @IsOptional() @IsBoolean() conFactura?: boolean;
  @IsOptional() @IsString() @MaxLength(120) escuela?: string;
  @IsOptional() @IsString() puesto?: string;
  @IsOptional() @IsString() @MaxLength(120) alumno?: string;
  @IsOptional() @IsString() nivel?: string;
  @IsOptional() @IsString() @MaxLength(200) dependenciaMotivo?: string;
  @IsOptional() @IsString() @MaxLength(500) comentarios?: string;
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => VehiculoNuevoDto) vehiculos?: VehiculoNuevoDto[];
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => TagNuevoDto) tags?: TagNuevoDto[];
}

export class EditarTitularDto {
  @IsOptional() @IsString() @MaxLength(120) nombre?: string;
  @IsOptional() @IsString() celular?: string | null;
  @IsOptional() @IsString() correo?: string | null;
  @IsOptional() @IsUUID() unidadId?: string;
  @IsOptional() @IsString() tenencia?: string | null;
  @IsOptional() @IsString() @MaxLength(120) razonSocial?: string | null;
  @IsOptional() @IsBoolean() conFactura?: boolean;
  @IsOptional() @IsString() @MaxLength(120) escuela?: string | null;
  @IsOptional() @IsString() puesto?: string | null;
  @IsOptional() @IsString() @MaxLength(120) alumno?: string | null;
  @IsOptional() @IsString() nivel?: string | null;
  @IsOptional() @IsString() @MaxLength(200) dependenciaMotivo?: string | null;
  @IsOptional() @IsString() @MaxLength(500) comentarios?: string | null;
}

/** Solo los datos opcionales que marca REQ-126 más el correo; lo que ya tiene valor no se cambia por aquí (REQ-129). */
export class CompletarTitularDto {
  @IsOptional() @IsString() celular?: string | null;
  @IsOptional() @IsString() correo?: string | null;
  @IsOptional() @IsString() tenencia?: string | null;
  @IsOptional() @IsString() @MaxLength(120) razonSocial?: string | null;
  @IsOptional() @IsString() @MaxLength(120) escuela?: string | null;
  @IsOptional() @IsString() @MaxLength(120) alumno?: string | null;
  @IsOptional() @IsString() nivel?: string | null;
}

export class CompletarVehiculoDto {
  @IsOptional() @IsString() @MaxLength(80) marcaModelo?: string | null;
  @IsOptional() @IsString() @MaxLength(20) placas?: string | null;
}

export class BajaDto {
  @IsOptional() @IsString() @MaxLength(300) motivo?: string;
}

/** Nota visible al cobrar (spec 004, R-6); `""`, `null` o sin el campo la borran. */
export class NotaTitularDto {
  @IsOptional() @IsString() @MaxLength(300) nota?: string | null;
}

/**
 * Cambio de tipo del titular (spec 005, R-2). `unidadId` la exige el residente (si no tiene una); el teléfono, el tipo destino
 * que lo pide (si no tiene uno real). `motivo` es obligatorio: sin él, 422 `MOTIVO_REQUERIDO`.
 */
export class ConvertirTipoDto {
  @IsIn(['residente', 'proveedor', 'escolar', 'visita_programada', 'personal_especial']) tipo!: TipoTitularDto;
  @IsOptional() @IsUUID() unidadId?: string;
  @IsOptional() @IsString() tenencia?: string;
  @IsOptional() @IsString() celular?: string;
  @IsOptional() @IsString() @MaxLength(300) motivo?: string;
}

export class CrearVehiculoDto {
  @IsOptional() @IsString() @MaxLength(80) marcaModelo?: string;
  @IsOptional() @IsString() @MaxLength(20) placas?: string;
}

export class EditarVehiculoDto {
  @IsOptional() @IsString() @MaxLength(80) marcaModelo?: string | null;
  @IsOptional() @IsString() @MaxLength(20) placas?: string | null;
}

export class CrearTagDto {
  @IsString() numero!: string;
  @IsOptional() @IsUUID() vehiculoId?: string;
}

export class EditarTagDto {
  @IsOptional() @IsUUID() unidadId?: string;
  @IsOptional() @IsUUID() vehiculoId?: string;
}

export class CambiarEstadoTagDto {
  /** `activar` solo sirve para un TAG que quedó PENDIENTE DE ACTIVAR de antes de la 003 (REQ-30). */
  @IsIn(['sacar', 'reintegrar', 'cancelar', 'activar']) accion!: AccionTag;
  @IsOptional() @IsString() @MaxLength(300) motivo?: string;
}

export class VehiculoDeTagDto {
  id!: string;
  /** Marca o modelo, como se capturó. */
  descripcion!: string;
  placas!: string | null;
}

export class TagRelacionadoDto {
  id!: string;
  numero!: string;
}

export class AdeudoPrevioDto {
  /** Primer mes adeudado (AAAA-MM). */
  desde!: string;
  /** Último mes adeudado (AAAA-MM): el anterior al cambio de tipo. */
  hasta!: string;
  meses!: number;
}

export class TagVistaDto {
  id!: string;
  numero!: string;
  /** Mes hasta el que está pagado (AAAA-MM), o nulo. */
  pagadoHasta!: string | null;
  estadoCobranza!: 'OK' | 'AVISAR' | 'MOROSO' | 'SUSPENDER' | 'SIN_PAGO';
  /**
   * Spec 017 (D-3): etiqueta de SUSPENDER (los dos fuera de la carga). `SUSPENDIDO` en el primer corte sin pagar, `MOROSO`
   * desde el segundo (periodos de atraso al corte − meses de gracia ≥ 2). Nulo si `estadoCobranza` no es SUSPENDER.
   */
  suspension!: 'SUSPENDIDO' | 'MOROSO' | null;
  mesesAtraso!: number;
  estadoAdmin!: 'activo' | 'sacado' | 'cancelado' | 'pendiente_activar';
  sinCobro!: boolean;
  /** El vehículo al que corresponde el TAG, si lo tiene. */
  vehiculo!: VehiculoDeTagDto | null;
  /** Motivo del último cambio de estado administrativo ('reposición', 'anulación' o el capturado). */
  motivoEstado!: string | null;
  /** Cuándo se dio de baja (ISO); solo si `estadoAdmin` es `cancelado`. */
  bajaEn!: string | null;
  /** TAG al que repuso este. */
  reemplazaA!: TagRelacionadoDto | null;
  /** TAG que repuso a este. */
  reemplazadoPor!: TagRelacionadoDto | null;
  /** Lo que debía al dejar de cobrarse por un cambio de tipo (spec 005, R-7): solo se ve, no se cobra; nulo si no aplica. */
  adeudoPrevio!: AdeudoPrevioDto | null;
  /** Solo en una privada por casa (spec 008): lo cubre la cuota de su casa (su pagado hasta es el de la casa). */
  cubiertoPorCasa?: boolean;
}

export class VehiculoVistaDto {
  id!: string;
  marcaModelo!: string | null;
  placas!: string | null;
  marbete!: string | null;
}

export class TicketResumenDto {
  id!: string;
  folio!: number | null;
  estado!: string;
  totalCentavos!: number;
  creadoEn!: string;
}

export class DatosFiscalesVistaDto {
  id!: string;
  rfc!: string;
  razonSocial!: string;
}

export class UnidadResumenDto {
  id!: string;
  clave!: string;
}

/** Un titular con teléfono provisional (003/REQ-16). */
export class TitularSinTelefonoDto {
  id!: string;
  nombre!: string;
  tipo!: 'residente' | 'proveedor' | 'escolar';
  unidad!: { id: string; clave: string } | null;
}

export class PersonaRefDto {
  id!: string;
  nombre!: string;
}

export class AltaImportacionDto {
  id!: string;
  en!: string;
}

/** REQ-46: cuándo y quién dio de alta al titular; en los importados, `por` es quien confirmó la importación. */
export class AltaTitularDto {
  en!: string;
  por!: PersonaRefDto | null;
  importacion!: AltaImportacionDto | null;
}

/** Estado de la casa en una privada por casa (spec 008): lo pagado por la casa cubre los TAGs de sus residentes. */
export class CasaVistaDto {
  unidadId!: string;
  clave!: string;
  /** AAAA-MM; nulo si la casa nunca ha pagado. */
  pagadoHasta!: string | null;
  estadoCobranza!: 'OK' | 'AVISAR' | 'MOROSO' | 'SUSPENDER' | 'SIN_PAGO';
  /**
   * Spec 017 (D-3): etiqueta de SUSPENDER (los dos fuera de la carga). `SUSPENDIDO` en el primer corte sin pagar, `MOROSO`
   * desde el segundo (periodos de atraso al corte − meses de gracia ≥ 2). Nulo si `estadoCobranza` no es SUSPENDER.
   */
  suspension!: 'SUSPENDIDO' | 'MOROSO' | null;
  mesesAtraso!: number;
}

export class TitularFichaDto {
  id!: string;
  tipo!: TipoTitularDto;
  nombre!: string;
  /** `null` si falta, también cuando en la base está el teléfono provisional (003/REQ-13). */
  celular!: string | null;
  /** `true` si el titular tiene el teléfono provisional: la ficha lo marca "Falta dato" (003/REQ-13). */
  telefonoProvisional!: boolean;
  correo!: string | null;
  estado!: 'activo' | 'baja';
  motivoBaja!: string | null;
  tenencia!: string | null;
  razonSocial!: string | null;
  conFactura!: boolean;
  escuela!: string | null;
  puesto!: string | null;
  alumno!: string | null;
  nivel!: string | null;
  dependenciaMotivo!: string | null;
  comentarios!: string | null;
  /** Nota visible al cobrar (spec 004); `null` si no hay. */
  nota!: string | null;
  unidad!: UnidadResumenDto | null;
  vehiculos!: VehiculoVistaDto[];
  tags!: TagVistaDto[];
  ultimosTickets!: TicketResumenDto[];
  datosFiscales!: DatosFiscalesVistaDto[];
  alta!: AltaTitularDto;
  /** Solo en una privada por casa y si la casa cubre a este titular (residente activo con casa; spec 008). */
  casa?: CasaVistaDto;
}

export class HistorialTagDto {
  en!: string;
  /** Nulo cuando el autor es una cuenta de residente (app). */
  usuarioId!: string | null;
  autor!: 'usuario' | 'residente';
  accion!: string;
  antes!: unknown;
  despues!: unknown;
  motivo!: string | null;
}

export type TipoHistorial = 'todos' | 'titular' | 'tags' | 'tickets' | 'documentos';

export class ConsultaHistorialDto {
  @IsOptional() @IsIn(['todos', 'titular', 'tags', 'tickets', 'documentos']) tipo?: TipoHistorial;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) pagina?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) tamano?: number;
}

/** REQ-47: un movimiento de la bitácora que toca al titular, con su frase ya armada. */
export class MovimientoDto {
  id!: number;
  en!: string;
  tipo!: 'titular' | 'tags' | 'tickets' | 'documentos';
  accion!: string;
  frase!: string;
  /** `residente` cuando lo hizo una cuenta de la app: entonces `usuario` es nulo. */
  autor!: 'usuario' | 'residente';
  usuario!: PersonaRefDto | null;
  autorizo!: PersonaRefDto | null;
  antes!: unknown;
  despues!: unknown;
  motivo!: string | null;
}

export class HistorialTitularDto {
  items!: MovimientoDto[];
  /** Movimientos que cumplen el filtro (para paginar). */
  cantidad!: number;
  /** El primer movimiento que la bitácora tiene del titular, sin filtro; nulo si no tiene ninguno (REQ-48). */
  primerRegistro!: string | null;
}
