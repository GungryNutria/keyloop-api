import { ApiProperty } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsDefined, IsOptional, IsUUID, Matches, ValidateNested } from 'class-validator';

/** Spec 025, T-2: a lo más tantos TAGs con anualidad en un Pagar. */
export const MAX_TAGS_ANUAL = 50;

/** La versión de los términos y condiciones (`TERMINOS_VIGENTES`) que el residente aceptó en el Pagar (T-2b). */
export class TerminosAceptadosDto {
  /** `AAAA-MM-DD`, con sufijo `-n` opcional: la versión que mostró la web. Si no es la vigente, 409 `TERMINOS_DESACTUALIZADOS`. */
  @Matches(/^[0-9]{4}-[0-9]{2}-[0-9]{2}(-[0-9]+)?$/)
  version!: string;
}

/**
 * El cuerpo del Pagar (spec 020 F2): la aceptación de los términos (obligatoria) y, desde la spec 025 (T-2), los TAGs que pagan anualidad.
 * El monto, los meses, el titular y la división en pagos los decide el servidor (lo mismo que la caja y el aviso, `borradorAPagar` +
 * `vistaPrevia`); cualquier otro campo (`totalCentavos`, `titularId`…) responde 400 VALIDACION.
 */
export class CrearPagoEnLineaDto {
  @IsDefined()
  @ValidateNested()
  @Type(() => TerminosAceptadosDto)
  terminos!: TerminosAceptadosDto;

  /**
   * Spec 025, T-2: los TAGs (ids) que pagan la anualidad en lugar de la mensualidad (lo vencido + 12 meses, sin promo). La misma selección
   * que la vista previa (`GET a-pagar?anual=`). 422 `ANUALIDAD_NO_DISPONIBLE` en una privada que cobra por casa o con un TAG de un titular
   * que no es residente. Si la selección pasa del tope por pago, el POST crea solo el primer pago de `division`.
   */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_TAGS_ANUAL)
  @IsUUID('all', { each: true })
  anual?: string[];
}

/** Spec 025, T-2: la consulta de la vista previa del Pagar. */
export class ConsultaAPagarDto {
  /** Los TAGs que pagarían anualidad (`?anual=<id>,<id>` o `?anual=<id>&anual=<id>`); los mismos que `anual` del POST. */
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.split(',').map((x) => x.trim()).filter((x) => x !== '') : value))
  @IsArray()
  @ArrayMaxSize(MAX_TAGS_ANUAL)
  @IsUUID('all', { each: true })
  anual?: string[];

  /**
   * Review #102 (M1): `true` pide la vista previa sin ninguna anualidad, igual que `?anual=` vacío (un cliente como `openapi-fetch` no
   * manda un arreglo vacío). Sin `anual` ni `sinAnual`, se sigue la selección de una división pendiente (Q-3 B). No va con `anual`.
   */
  @IsOptional()
  @Transform(({ value }) => (value === 'true' || value === '1' ? true : value === 'false' || value === '0' ? false : value))
  @IsBoolean()
  sinAnual?: boolean;
}

/** Un concepto del pago, tal como se congeló (sin importes: lo congelado es el total). */
export class ConceptoPagoEnLineaDto {
  /** `mensual`: la mensualidad de un TAG; `anual`: su anualidad (spec 025, T-2; 12 meses); `cuota_unidad`: la cuota de la casa. */
  @ApiProperty({ enum: ['mensual', 'anual', 'cuota_unidad'] })
  tipo!: 'mensual' | 'anual' | 'cuota_unidad';
  /** En `mensual` y `anual`. */
  tagId!: string | null;
  /** En `mensual` y `anual`; nulo también si el TAG ya no es del titular. */
  numero!: string | null;
  /** Solo en `cuota_unidad`: la clave de la casa. */
  unidad!: string | null;
  /** AAAA-MM. */
  desdeMes!: string;
  hastaMes!: string;
  meses!: number;
}

/**
 * Spec 025: la referencia para transferir por SPEI (la que dio Openpay al crear el cargo). Va en el pago solo mientras está `pendiente` y
 * vigente.
 */
export class ReferenciaSpeiDto {
  /** La CLABE de 18 dígitos a la que se transfiere. */
  clabe!: string;
  /** El banco de esa CLABE (como lo da Openpay), o nulo. */
  banco!: string | null;
  /** La referencia que va en el concepto de la transferencia, o nula. */
  referencia!: string | null;
  /** ISO 8601: hasta cuándo vale la referencia (24 h). Una transferencia después puede no aplicarse y se devuelve. */
  venceEn!: string;
  /** Lo que hay que transferir, exacto: el total más el cargo por servicio. Un monto distinto no se aplica y se devuelve. */
  importeCentavos!: number;
  /** Spec 025, T-2 (Q-2): el convenio para pagar como servicio (BBVA), si Openpay lo da; nulo si no. */
  convenio!: string | null;
}

/** Spec 025, T-2 (Q-3 B): el lugar de un pago en su división por tope (`numero` de `de`). */
export class DivisionPagoDto {
  numero!: number;
  de!: number;
}

/** Un pago en línea del residente. Nunca trae datos de la tarjeta. */
export class PagoEnLineaDto {
  id!: string;
  /**
   * `creando` (todavía sin cargo en la pasarela), `pendiente` (esperando el pago en el formulario de Openpay), `expirado` (pasó su
   * vigencia sin cobro), `aplicado` (cobrado y con ticket), `por_reembolsar` y `reembolsado` (el dinero llegó pero el pago ya no aplicaba),
   * `rechazado`.
   */
  @ApiProperty({ enum: ['creando', 'pendiente', 'expirado', 'aplicado', 'por_reembolsar', 'reembolsado', 'rechazado'] })
  estado!: 'creando' | 'pendiente' | 'expirado' | 'aplicado' | 'por_reembolsar' | 'reembolsado' | 'rechazado';
  /** Spec 025: `spei` (transferencia, el único que ofrece el portal) o `tarjeta` (pagos de la F2). */
  @ApiProperty({ enum: ['tarjeta', 'spei'] })
  medio!: 'tarjeta' | 'spei';
  /** El total congelado al crear el pago: lo que paga de cuotas (el total del ticket). */
  totalCentavos!: number;
  /** Spec 025: el cargo por servicio en línea ($6.00 con IVA incluido en SPEI; 0 con tarjeta). No es parte del total del ticket. */
  cargoServicioCentavos!: number;
  /** Lo que cobra la pasarela: `totalCentavos` + `cargoServicioCentavos`. */
  importeCentavos!: number;
  /**
   * El formulario de pago de Openpay (`https:` y el host de Openpay del ambiente). Solo con tarjeta, mientras el pago está `pendiente` y
   * vigente; si no, nulo. La web navega solo a una URL así (S4).
   */
  url!: string | null;
  /** Spec 025: la referencia SPEI, solo mientras el pago está `pendiente` y vigente; si no (o con tarjeta), nula. */
  spei!: ReferenciaSpeiDto | null;
  /** ISO 8601: hasta cuándo se puede pagar este intento (30 min con tarjeta, 24 h con SPEI). */
  expiraEn!: string;
  /** El ticket que generó (solo `aplicado`, o `por_reembolsar` tras anularlo). */
  ticketId!: string | null;
  /** El folio de ese ticket (mismo criterio que `ticketId`). */
  folio!: number | null;
  /** AAAA-MM: el periodo que vencía cuando se creó el pago. */
  periodo!: string;
  /** Lo que paga, congelado: las mensualidades y anualidades de los TAGs y la cuota de la casa, con sus meses. */
  conceptos!: ConceptoPagoEnLineaDto[];
  /** Spec 025, T-2 (Q-3 B): si la selección se dividió por el tope, qué pago es este («pago 2 de 2»); nulo si fue un solo pago. */
  division!: DivisionPagoDto | null;
  /**
   * Por qué no se aplicó, solo en `por_reembolsar`, `reembolsado` y `rechazado` (nulo en los demás o si no se sabe, salvo `CANCELADO`):
   * - un código del cobro, si ya no aplicaba al confirmar: `MES_YA_PAGADO` (lo pagaste en la caja), `TOTAL_CAMBIO` (cambió la tarifa),
   *   `TAG_SUSPENDIDO`, `CASA_SUSPENDIDA`, `TITULAR_EN_BAJA`, `MODALIDAD_CAMBIO`…;
   * - `MONTO_DISTINTO` o `CARGO_DISTINTO`: lo que cobró la pasarela no corresponde al pago;
   * - `REEMBOLSADO_FUERA`: el cargo ya se había devuelto en Openpay;
   * - `TICKET_ANULADO`: la oficina anuló el ticket de este pago y se devuelve a la tarjeta (T-4);
   * - `PAGO_RECHAZADO`: Openpay o el banco no cobraron; `SIN_CARGO`: el pago nunca llegó a Openpay;
   * - `OTRO`.
   * Spec 025, T-2: `CANCELADO` en un `expirado`: el residente canceló la referencia.
   */
  motivo!: string | null;
  /** ISO 8601. */
  creadoEn!: string;
  /** ISO 8601: cuándo se aplicó (se creó su ticket); nulo si nunca se aplicó. */
  aplicadoEn!: string | null;
  /**
   * ISO 8601: cuándo salió el reembolso; nulo si no se ha reembolsado. Con `motivo = REEMBOLSADO_FUERA` (lo devolvieron en el dashboard de
   * Openpay) es cuándo lo detectamos, no cuándo se hizo.
   */
  reembolsadoEn!: string | null;
  /** Spec 025, T-3: lo que llegó de la transferencia SPEI (nulo si no ha llegado o con tarjeta). */
  recibidoCentavos!: number | null;
  /**
   * Spec 025 (frame 14): ISO 8601, cuándo llegó la transferencia SPEI (la fecha de pago que reporta Openpay al confirmarla). Nulo con
   * tarjeta, mientras no ha llegado, si Openpay no manda la fecha del cargo y en los SPEI que llegaron antes de este campo y no se aplicaron
   * (esos no guardaban la fecha).
   */
  recibidoEn!: string | null;
  /**
   * Spec 025, T-3 (frame 14): lo que te devolvemos por transferencia si el SPEI no se aplicó (`por_reembolsar`, o ya `reembolsado`): con
   * `MONTO_DISTINTO`, lo que llegó; si ya no aplicaba o se anuló el ticket, el total más el cargo por servicio. Nulo en los demás casos.
   */
  aDevolverCentavos!: number | null;
  /** Spec 025, T-3 (frame 14, M3 del review): la clave de rastreo de la transferencia con la que se le devolvió; nula si no. */
  claveRastreo!: string | null;
}

/** Lo vencido que va antes de la anualidad (REQ-59). */
export class VencidasAnualDto {
  /** AAAA-MM. */
  desde!: string;
  meses!: number;
}

/**
 * Spec 025, T-2: la anualidad que se le ofrece a un TAG en el Pagar (Q3-A: en cualquier TAG con su mensualidad, deba o no; solo TAGs de
 * residente y nunca en una privada que cobra por casa). Lo vencido va antes, como mensualidades, y la anualidad cubre el periodo siguiente
 * a lo vencido más 11. En línea cobra siempre 12 meses (sin la promo del mes de regalo).
 */
export class OpcionAnualDto {
  /** Si viene en la selección (`anual`) de esta vista previa. */
  elegida!: boolean;
  /** Lo vencido que se paga antes de la anualidad, o nulo. */
  vencidas!: VencidasAnualDto | null;
  /** AAAA-MM: el primer y el último mes de la anualidad. */
  desde!: string;
  hasta!: string;
  /** Lo que paga ese TAG con anualidad: lo vencido + 12 meses (sin el cargo por servicio). */
  importeCentavos!: number;
  /** De `importeCentavos`, lo vencido (0 sin vencidas); la anualidad es la diferencia. */
  vencidasCentavos!: number;
}

/** Un renglón de lo que se pagaría en línea ahora (T-2b). */
export class RenglonAPagarDto {
  /** `mensual`: la mensualidad de un TAG; `anual`: su anualidad (spec 025, T-2); `cuota_unidad`: la cuota de la casa (cobro por casa). */
  @ApiProperty({ enum: ['mensual', 'anual', 'cuota_unidad'] })
  tipo!: 'mensual' | 'anual' | 'cuota_unidad';
  /** En `mensual` y `anual`. */
  tagId!: string | null;
  numero!: string | null;
  /** Solo en `cuota_unidad`: la clave de la casa (`UNO-B-204`). */
  unidad!: string | null;
  /** AAAA-MM. */
  desdeMes!: string;
  hastaMes!: string;
  /** Los meses que cobra (en `anual`, 12). */
  meses!: number;
  precioUnitarioCentavos!: number;
  importeCentavos!: number;
  /**
   * `debe`: adeudo (como `GET /residente/adeudo`: MOROSO, SUSPENDER o SIN_PAGO); `por_vencer`: la mensualidad del periodo que vence (al
   * corriente; con `variante = al_corriente` es adelantar ese periodo).
   */
  @ApiProperty({ enum: ['debe', 'por_vencer'] })
  situacion!: 'debe' | 'por_vencer';
  /** El estado de cobranza actual del TAG o la casa. */
  @ApiProperty({ enum: ['OK', 'AVISAR', 'MOROSO', 'SUSPENDER', 'SIN_PAGO'] })
  estadoCobranza!: 'OK' | 'AVISAR' | 'MOROSO' | 'SUSPENDER' | 'SIN_PAGO';
  /**
   * AAAA-MM-DD, inclusivo. En `debe` con MOROSO, el último día para pagar antes de pasar a SUSPENDER (el `ultimoDiaPago` del adeudo); nulo
   * en SUSPENDER y SIN_PAGO. En `por_vencer`, el último día que cubre lo ya pagado (el `venceEl` del periodo anterior al que vence).
   */
  fechaLimite!: string | null;
  /**
   * Spec 025 (frame 05, «· N TAGs incluidos»): solo en `cuota_unidad`, cuántos TAGs cubre hoy la casa (de todos sus residentes, los de
   * `casa.tagsCubiertos` de la vista previa); nulo en `mensual` y `anual`, y en `cuota_unidad` si la vista no trae la casa.
   */
  tagsIncluidos!: number | null;
  /** Spec 025, T-2: en qué pago de `division` va el renglón (su `numero`; el primero es el que crea el POST). */
  pago!: number;
  /** Spec 025, T-2: la anualidad que se le ofrece al TAG, en su último renglón (el `anual` si ya la eligió); nula en los demás. */
  opcionAnual!: OpcionAnualDto | null;
}

/**
 * Spec 025, T-2 (Q1-A): un pago de la división de una selección que pasa del tope por pago. Cada uno lleva su cargo por servicio. El POST
 * crea solo el primero; cuando se aplica, la vista previa con la misma selección ofrece el siguiente.
 */
export class GrupoAPagarDto {
  /** Su número en la división (1 = el que crea el POST, o el siguiente de una división ya empezada: «pago 2 de 2»). */
  numero!: number;
  /** Los TAGs con algo en este pago (un TAG que solo pasa del tope sale en dos: sus vencidas en uno y su anualidad en el siguiente). */
  tagIds!: string[];
  /** Los TAGs cuya anualidad va en este pago. */
  anual!: string[];
  /** Si la cuota de la casa va en este pago. */
  cuotaCasa!: boolean;
  totalCentavos!: number;
  cargoServicioCentavos!: number;
  /** total + cargo: lo que se transfiere en este pago. */
  importeCentavos!: number;
}

/** El pago abierto y vigente del titular, que el `POST` devolvería (con su total congelado) en lugar de crear otro. */
export class PagoEnCursoDto {
  id!: string;
  @ApiProperty({ enum: ['tarjeta', 'spei'] })
  medio!: 'tarjeta' | 'spei';
  /** El total congelado al crearlo (cuotas), aunque la caja haya cobrado después. */
  totalCentavos!: number;
  /** Spec 025: su cargo por servicio. */
  cargoServicioCentavos!: number;
  /** Lo que cobra la pasarela: total + cargo por servicio. */
  importeCentavos!: number;
  /** ISO 8601: hasta cuándo se puede pagar ese intento. */
  expiraEn!: string;
}

/**
 * La vista previa del Pagar (`GET /residente/pagos/a-pagar`, T-2b): lo que haría `POST /residente/pagos` (con una llave nueva) en este
 * instante.
 * - Con `pagoEnCurso`: el `POST` devuelve ese pago con su total congelado; no se calcula nada (`variante` nulo, `renglones` vacíos y
 *   totales en 0; `periodo` es el del pago).
 * - Sin él: lo que congelaría (la misma función que el `POST`).
 * Solo el `POST` da `CORREO_REQUERIDO`, `PAGO_EN_CURSO` (el pago abierto de otro titular de la casa), `DEMASIADOS_INTENTOS` (429) y el tope
 * del día de la privada.
 */
export class APagarDto {
  /**
   * `debe`: tiene adeudo (se suma lo que vence); `por_vencer`: sin adeudo y dentro de los días de aviso del periodo que vence;
   * `al_corriente`: sin adeudo y antes de esos días (adelantar el periodo que vence). Nulo con `pagoEnCurso`.
   */
  @ApiProperty({ enum: ['debe', 'por_vencer', 'al_corriente'], nullable: true })
  variante!: 'debe' | 'por_vencer' | 'al_corriente' | null;
  /** AAAA-MM: el periodo que vence hoy (el que se congelaría), o el del pago en curso. */
  periodo!: string;
  renglones!: RenglonAPagarDto[];
  subtotalCentavos!: number;
  ivaCentavos!: number;
  /** El total de las cuotas de un pago nuevo, el del ticket (0 con `pagoEnCurso`). */
  totalCentavos!: number;
  /** Spec 025: el medio con que se crearía el pago (`spei`); nulo con `pagoEnCurso`. */
  @ApiProperty({ enum: ['tarjeta', 'spei'], nullable: true })
  medio!: 'tarjeta' | 'spei' | null;
  /**
   * Spec 025 (LFPC art. 7 Bis): el cargo por servicio en línea, «Cargo por servicio en línea $6.00» con IVA incluido; se muestra aparte del
   * total antes de pagar (0 con `pagoEnCurso`).
   */
  cargoServicioCentavos!: number;
  /** Lo que cobraría la pasarela con un pago nuevo: total + cargo (0 con `pagoEnCurso`: entonces cobra `pagoEnCurso.importeCentavos`). */
  importeCentavos!: number;
  /** El pago abierto vigente del titular, o nulo. */
  pagoEnCurso!: PagoEnCursoDto | null;
  /**
   * Spec 025, T-2: los pagos en que se divide la selección (uno si cabe en el tope por pago; vacío con `pagoEnCurso`). `renglones` trae
   * toda la selección (cada uno con su `pago`); los totales y el importe de arriba son los del primero, el que crea el POST.
   * Q-3 B: sin `?anual`, si el último pago aplicado del titular en el periodo fue parte de una división sin terminar, se sigue con su
   * selección y la numeración sigue (el primero es «pago 2 de 2»); con `?anual`, gana la selección de la web.
   */
  division!: GrupoAPagarDto[];
}
