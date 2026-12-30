import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, ValidateNested } from 'class-validator';

export type TipoTitularDto = 'residente' | 'proveedor' | 'escolar' | 'visita_programada' | 'personal_especial';
export type AccionTag = 'cancelar' | 'activar' | 'reactivar' | 'suspender' | 'reanudar';

/** `placas`: máximo 8 letras o números (spec 040); guiones y espacios no cuentan. Aplica a toda captura, no a la importación. */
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

/**
 * Spec 044: los datos de la Constancia de Situación Fiscal, el uso de CFDI y el correo al que se manda la factura. Todos son obligatorios; lo que falte
 * o esté mal sale en 400 `VALIDACION`, con `campos[].codigo` `requerido`, `invalido`, `generico` (RFC) o `incompatible` (régimen con la persona, o uso
 * con el régimen). Las claves están en `GET /catalogos/fiscales`.
 */
export class DatosFiscalesDto {
  /** 13 caracteres, o 12 si es empresa; se guarda en mayúsculas. */
  @IsOptional() @IsString() @MaxLength(40) rfc!: string;
  @IsOptional() @IsString() @MaxLength(254) razonSocial!: string;
  @IsOptional() @IsString() @MaxLength(10) regimenFiscal!: string;
  @IsOptional() @IsString() @MaxLength(10) codigoPostal!: string;
  @IsOptional() @IsString() @MaxLength(10) usoCfdi!: string;
  @IsOptional() @IsString() @MaxLength(254) correo!: string;
}

/**
 * Obligatorios del alta (spec 040; también en `alta.titular` del cobro y su vista previa): nombre y `celular` en todos los tipos;
 * `unidadId` en residente; `puesto` en escolar, con `alumno` y `nivel` si es padre de familia o `escuela` si es docente; y
 * `dependenciaMotivo` en personal especial. Lo que falte sale en 400 `VALIDACION` con `campos[].codigo` `requerido`.
 */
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
  /** Nota visible al cobrar (spec 004, R-6) desde el alta: hasta 300 caracteres; `""`, solo espacios o `null` = sin nota. Solo la captura la caja. */
  @IsOptional() @IsString() @MaxLength(300) nota?: string | null;
  /** Spec 044, opcional: solo residente y proveedor (422 `FACTURA_NO_DISPONIBLE` en los demás). Sus errores van con prefijo: `datosFiscales.rfc`. */
  @IsOptional() @ValidateNested() @Type(() => DatosFiscalesDto) datosFiscales?: DatosFiscalesDto;
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => VehiculoNuevoDto) vehiculos?: VehiculoNuevoDto[];
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => TagNuevoDto) tags?: TagNuevoDto[];
  /**
   * Spec 050: el `altaId` con el que se subieron sus documentos y se firmó (`/altas-en-espera`). Con el almacén encendido, un residente sin los que pide su
   * tenencia es 422 `DOCUMENTOS_REQUERIDOS` (`detalles`: `faltan`, `requeridos` y `vencidos`, lo subido en una ancla vencida) y no se crea nada; al
   * darlo de alta se le ligan. Con `FIRMAS_ALTA_EXIGIR`, el mismo 422 si a un residente, proveedor o escolar le falta firmar: `detalles.firmas[]` =
   * `{ clase, titulo, version, motivo }` (`SIN_FIRMAR`, `VERSION_NUEVA` o `DATOS_CAMBIARON`: se firmó con otro nombre u otra unidad). 409 `ALTA_YA_REGISTRADA` (`detalles.titularId`) si esa ancla ya se usó.
   * De un pre-registro (spec 051) las firmas se exigen siempre; vencido es el mismo 422, y 409 `PRE_REGISTRO_PERDIDO` si esta sesión no lo tiene tomado.
   */
  @IsOptional() @IsUUID() documentosAlta?: string;
}

/** SCRUM-85: los valores que la persona tenía en pantalla de los campos que manda; nulo o vacío, si no había. */
export class TitularVistoDto {
  @IsOptional() @IsString() @MaxLength(2000) nombre?: string | null;
  @IsOptional() @IsString() @MaxLength(2000) celular?: string | null;
  @IsOptional() @IsString() @MaxLength(2000) correo?: string | null;
  @IsOptional() @IsString() @MaxLength(2000) unidadId?: string | null;
  @IsOptional() @IsString() @MaxLength(2000) tenencia?: string | null;
  @IsOptional() @IsString() @MaxLength(2000) razonSocial?: string | null;
  @IsOptional() @IsBoolean() conFactura?: boolean | null;
  @IsOptional() @IsString() @MaxLength(2000) escuela?: string | null;
  @IsOptional() @IsString() @MaxLength(2000) puesto?: string | null;
  @IsOptional() @IsString() @MaxLength(2000) alumno?: string | null;
  @IsOptional() @IsString() @MaxLength(2000) nivel?: string | null;
  @IsOptional() @IsString() @MaxLength(2000) dependenciaMotivo?: string | null;
  @IsOptional() @IsString() @MaxLength(2000) comentarios?: string | null;
}

/** Editar no exige lo que ya faltaba (salvo el teléfono de residente, proveedor y escolar), pero no deja vaciar un obligatorio del alta que tenía valor. */
export class EditarTitularDto {
  /**
   * SCRUM-84: obligatorio si cambia el celular de un residente que ya usa el portal (422 `CUENTA_PORTAL_SIN_DECIDIR`). `conservar`: es la misma
   * persona; `retirar`: el número estaba mal.
   */
  @IsOptional() @IsIn(['conservar', 'retirar']) cuentaPortal?: 'conservar' | 'retirar';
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
  /** SCRUM-85: 409 `TITULAR_CAMBIO`, sin guardar nada, si un campo que se manda ya no es el que se veía ni el nuevo: `detalles.campos` (sus nombres) y `detalles.vigentes`. Sin él no se revisa. `detalles` puede faltar: si el celular, el tipo o el estado cambiaron justo al guardar, hay que recargar la ficha. */
  @IsOptional() @ValidateNested() @Type(() => TitularVistoDto) visto?: TitularVistoDto;
}

/** Solo los datos opcionales que marca REQ-126 más el correo; lo que ya tiene valor no se cambia por aquí (REQ-129). */
export class CompletarTitularDto {
  @IsOptional() @IsString() celular?: string | null;
  @IsOptional() @IsString() correo?: string | null;
  @IsOptional() @IsString() tenencia?: string | null;
  @IsOptional() @IsString() @MaxLength(120) razonSocial?: string | null;
  @IsOptional() @IsString() @MaxLength(120) escuela?: string | null;
  /** Spec 028: `padre de familia` o `docente`; decide si lo alcanza el switch de acceso de padres. */
  @IsOptional() @IsString() puesto?: string | null;
  @IsOptional() @IsString() @MaxLength(120) alumno?: string | null;
  @IsOptional() @IsString() nivel?: string | null;
  /** Spec 040 (A10): solo en personal especial. */
  @IsOptional() @IsString() @MaxLength(200) dependenciaMotivo?: string | null;
}

export class CompletarVehiculoDto {
  @IsOptional() @IsString() @MaxLength(80) marcaModelo?: string | null;
  @IsOptional() @IsString() @MaxLength(20) placas?: string | null;
}

export class BajaDto {
  @IsOptional() @IsString() @MaxLength(300) motivo?: string;
}

/** SCRUM-85: la nota que se veía. */
export class NotaVistaDto {
  @IsOptional() @IsString() @MaxLength(2000) nota?: string | null;
}

/** Nota visible al cobrar (spec 004, R-6); `""`, `null` o sin el campo la borran. */
export class NotaTitularDto {
  @IsOptional() @IsString() @MaxLength(300) nota?: string | null;
  /** SCRUM-85: 409 `TITULAR_CAMBIO`, sin guardar nada, si un campo que se manda ya no es el que se veía ni el nuevo: `detalles.campos` (sus nombres) y `detalles.vigentes`. Sin él no se revisa. */
  @IsOptional() @ValidateNested() @Type(() => NotaVistaDto) visto?: NotaVistaDto;
}

/** Spec 021: el titular acepta (o ya no) recibir avisos de pago por WhatsApp en su celular. */
export class AvisosWhatsappDto {
  @IsBoolean() acepta!: boolean;
}

/** Spec 021: el consentimiento de avisos por WhatsApp tal como vale hoy. */
export class AvisosWhatsappVistaDto {
  /** Vigente: aceptó con el celular que el titular tiene hoy (AC-14); si después cambió de celular, `false`. */
  acepta!: boolean;
  /** Cuándo se registró la última decisión; nulo si nunca se registró o si fue con otro celular. */
  actualizadoEn!: string | null;
  /** Dónde se registró: en la caja o en el portal del residente; nulo como `actualizadoEn`. */
  origen!: 'caja' | 'portal' | null;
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

/** SCRUM-85: lo que se veía del vehículo. */
export class VehiculoVistoDto {
  @IsOptional() @IsString() @MaxLength(2000) marcaModelo?: string | null;
  @IsOptional() @IsString() @MaxLength(2000) placas?: string | null;
}

export class EditarVehiculoDto {
  @IsOptional() @IsString() @MaxLength(80) marcaModelo?: string | null;
  @IsOptional() @IsString() @MaxLength(20) placas?: string | null;
  /** SCRUM-85: 409 `TITULAR_CAMBIO`, sin guardar nada, si un campo que se manda ya no es el que se veía ni el nuevo: `detalles.campos` (sus nombres) y `detalles.vigentes`. Sin él no se revisa. */
  @IsOptional() @ValidateNested() @Type(() => VehiculoVistoDto) visto?: VehiculoVistoDto;
}

export class CrearTagDto {
  @IsString() numero!: string;
  @IsOptional() @IsUUID() vehiculoId?: string;
}

/** SCRUM-85: los ids que se veían; nulo o vacío, si no tenía. */
export class TagVistoDto {
  @IsOptional() @IsString() @MaxLength(2000) unidadId?: string | null;
  @IsOptional() @IsString() @MaxLength(2000) vehiculoId?: string | null;
}

export class EditarTagDto {
  @IsOptional() @IsUUID() unidadId?: string;
  @IsOptional() @IsUUID() vehiculoId?: string;
  /** SCRUM-85: 409 `TITULAR_CAMBIO`, sin guardar nada, si un campo que se manda ya no es el que se veía ni el nuevo: `detalles.campos` (sus nombres) y `detalles.vigentes`. Sin él no se revisa. */
  @IsOptional() @ValidateNested() @Type(() => TagVistoDto) visto?: TagVistoDto;
}

/**
 * Spec 036 (M1): `POST /tags/{id}/reanudar` y `POST /unidades/{id}/reanudar` (permiso `tag.reanudar`: también el cajero). Reactiva un TAG o una casa
 * suspendidos SIN ticket cuando el mes en curso ya está pagado (`SuspendidoDto.pagadoAlReanudar` con valor): queda pagado hasta ese mes.
 * `motivo` es obligatorio (422 `MOTIVO_REQUERIDO`, máx. 300). Si se cobra: 422 `REANUDAR_AL_COBRAR`. Si ya estaba reactivado: 409 `YA_REANUDADO`.
 * Tarifa $0 (no genera cobro): solo con `tag.estadoAdmin`, el cajero recibe 403.
 */
export class ReanudarDto {
  @IsOptional() @IsString() @MaxLength(300) motivo?: string;
}

export class CambiarEstadoTagDto {
  /**
   * `activar` solo sirve para un TAG que quedó PENDIENTE DE ACTIVAR de antes de la 003 (REQ-30). `reactivar` (spec 017, S-4):
   * un cancelado vuelve a activo con su pagado hasta (debe los meses que estuvo cancelado); no si lo repuso otro TAG (422
   * `TAG_REPUESTO_NO_REACTIVABLE`), si su alta se anuló (422 `TAG_ANULADO_NO_REACTIVABLE`) o si el titular está de baja (409
   * `TITULAR_EN_BAJA`) ni si su número ya se entregó otra vez (409 `TAG_REASIGNADO`, spec 041). `sacar` y `reintegrar` ya no existen (D-8): responden 400.
   * `suspender` / `reanudar` (spec 019): el TAG deja de cobrarse desde el periodo en curso y sale de la carga; al reanudar se cobra
   * desde el periodo en curso, los meses suspendidos no se deben y el adeudo anterior a la suspensión se conserva (un prepago no se
   * recorre). Solo TAGs activos con cobro; un TAG que cubre su casa (privada por casa) se suspende en la casa: 422
   * `SUSPENDER_POR_CASA`. `cancelar` un suspendido lo reanuda antes, en la misma transacción. Desde el T-0 complementario de la 019,
   * `suspender` aquí es 422 `SUSPENDER_CON_SOLICITUD`: se pide en `POST /tags/{id}/solicitar-suspension` y se aplica al aprobarla.
   */
  @IsIn(['cancelar', 'activar', 'reactivar', 'suspender', 'reanudar']) accion!: AccionTag;
  @IsOptional() @IsString() @MaxLength(300) motivo?: string;
  /** Solo con `suspender` (spec 019): se suspende en el momento, así que solo se admite el periodo en curso (AAAA-MM); otro valor es 400. */
  @IsOptional() @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, { message: 'AAAA-MM' }) desde?: string;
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

/** Spec 019: la suspensión de un TAG o una casa. No es `suspension` (la etiqueta de SUSPENDER de la spec 017). */
export class SuspendidoDto {
  /** Periodo desde el que no se cobra (AAAA-MM). */
  desde!: string;
  /** Ya empezó (desde ≤ el periodo en curso): no cobra ni entra a la carga. */
  vigente!: boolean;
  /** Lo que debía al suspenderse (de pagado hasta + 1 al periodo anterior a `desde`): se conserva al reanudar; nulo si nada. */
  adeudoPrevio!: AdeudoPrevioDto | null;
  /** Spec 036 (M1): el pagado hasta actual (AAAA-MM; nulo si nunca pagó). Con `pagadoAlReanudar`, lo que pase de ese mes se pierde al reanudar (sin reembolso). */
  pagadoHasta!: string | null;
  /**
   * Spec 036 (M1): con valor, hoy se reactiva SIN cobrar (`POST /tags/:id/reanudar`, `POST /unidades/:id/reanudar`) y queda pagado hasta ese mes (S0;
   * regresa en el mismo mes en que lo suspendieron, ya lo tenía pagado y no es escolar). Nulo: se cobra al reanudar. Informativo: al reanudar se recalcula.
   */
  pagadoAlReanudar?: string | null;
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
   * La etiqueta "Moroso" de la web es cualquier SUSPENDER (desde el primer corte); este `MOROSO` es solo 2 cortes o más.
   */
  suspension!: 'SUSPENDIDO' | 'MOROSO' | null;
  mesesAtraso!: number;
  /** Spec 017 (D-8): ya no hay `sacado`; los sacados son `cancelado` con `motivoEstado` `sacado`. */
  estadoAdmin!: 'activo' | 'cancelado' | 'pendiente_activar';
  /**
   * Spec 017 (S-4): solo en un `cancelado`, por qué no se puede reactivar: `REASIGNADO` (spec 041: ese número ya no es suyo: se marcó devuelto, se
   * bloqueó o lo tiene otra persona; gana a los demás), `REPUESTO` (lo reemplazó otro TAG) o `ANULADO` (se anuló el ticket que lo dio de alta). Nulo si se puede reactivar o si no está cancelado.
   */
  noReactivable!: 'REASIGNADO' | 'REPUESTO' | 'ANULADO' | null;
  sinCobro!: boolean;
  /** El vehículo al que corresponde el TAG, si lo tiene. */
  vehiculo!: VehiculoDeTagDto | null;
  /** Motivo del último cambio de estado administrativo ('reposición', 'anulación', 'sacado' (spec 017) o el capturado). */
  motivoEstado!: string | null;
  /** Cuándo se dio de baja (ISO); solo si `estadoAdmin` es `cancelado`. */
  bajaEn!: string | null;
  /** TAG al que repuso este. */
  reemplazaA!: TagRelacionadoDto | null;
  /** TAG que repuso a este. */
  reemplazadoPor!: TagRelacionadoDto | null;
  /** Lo que debía al dejar de cobrarse por un cambio de tipo (spec 005, R-7): solo se ve, no se cobra; nulo si no aplica. */
  adeudoPrevio!: AdeudoPrevioDto | null;
  /** Spec 019: nulo si no está suspendido. En una privada por casa, un TAG cubierto trae la suspensión de su casa. */
  suspendido!: SuspendidoDto | null;
  /**
   * Spec 028: el TAG de un padre de familia está fuera de la carga solo por el switch de la privada. Es aparte de la cobranza (se puede
   * cobrar). Falso en un TAG moroso, suspendido, cancelado o sin activar: conserva su propio motivo.
   */
  accesoPadresSuspendido!: boolean;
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
  regimenFiscal!: string;
  codigoPostal!: string;
  usoCfdi!: string;
  /** Nulo solo en datos de antes de la spec 044: así no se puede cobrar con factura. */
  correo!: string | null;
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

/** Spec 031: el portal del residente en la ficha de la caja. */
export class PortalVistaDto {
  /** Cuándo se creó la cuenta del portal (ISO); `null` si todavía no la activa («Sin activar»). */
  activadoEn!: string | null;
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
   * La etiqueta "Moroso" de la web es cualquier SUSPENDER (desde el primer corte); este `MOROSO` es solo 2 cortes o más.
   */
  suspension!: 'SUSPENDIDO' | 'MOROSO' | null;
  mesesAtraso!: number;
  /** Spec 019: nulo si la casa no está suspendida. */
  suspendido!: SuspendidoDto | null;
}

export class TitularFichaDto {
  /** SCRUM-84: solo en la respuesta de `PATCH` cuando cambió el celular de un residente: qué pasó con su cuenta del portal. */
  @ApiProperty({ enum: ['movida', 'separada', 'ya_tenia', 'sin_cuenta', 'retirada'], required: false })
  portalCambio?: 'movida' | 'separada' | 'ya_tenia' | 'sin_cuenta' | 'retirada';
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
  /** Vacío o un solo juego (spec 044). */
  datosFiscales!: DatosFiscalesVistaDto[];
  alta!: AltaTitularDto;
  /** Spec 021: consentimiento de avisos de pago por WhatsApp. */
  avisosWhatsapp!: AvisosWhatsappVistaDto;
  /** Spec 028: al menos un TAG del titular tiene `accesoPadresSuspendido`. */
  accesoPadresSuspendido!: boolean;
  /** Solo en una privada por casa y si la casa cubre a este titular (residente activo con casa; spec 008). */
  casa?: CasaVistaDto;
  /**
   * Spec 031: el portal del residente. Solo si el portal está encendido (`RESIDENTES_HABILITADO`) y el titular es un residente activo con
   * celular real; si no, se omite. `POST /titulares/:id/portal/restablecer` lo regresa a `activadoEn: null`.
   */
  portal?: PortalVistaDto;
}

export class HistorialTagDto {
  en!: string;
  /** Nulo cuando el autor es una cuenta de residente (app) o el sistema. */
  usuarioId!: string | null;
  /** `sistema`: lo escribió una migración (spec 017, p. ej. SACAR → Cancelado). */
  autor!: 'usuario' | 'residente' | 'sistema';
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
  /** `residente` cuando lo hizo una cuenta de la app y `sistema` cuando lo escribió una migración (spec 017): entonces `usuario` es nulo. */
  autor!: 'usuario' | 'residente' | 'sistema';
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
