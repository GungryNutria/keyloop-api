import type { Calendario } from './calendario';
import { Centavos, ivaCentavos } from './dinero';
import { ErrorNegocio } from './errores';
import { estadoCobranza } from './estado-cobranza';
import {
  compararMeses,
  diferenciaMeses,
  esFecha,
  Fecha,
  Mes,
  normalizarMes,
  periodoDe,
  siguienteMes,
  sumarMeses,
} from './meses';
import { verificarMetodoActivo } from './metodos-pago';
import { precioMensual, rangoVigenciaEscolar, Tarifa } from './precios';
import { aplicaConMetodo, MESES_ANUALIDAD, mesesCobradosAnualidad } from './promos';
import type { EstadoAdmin, EstadoCobranza, Metodo, MetodoCaja, TipoTitular } from './tipos';

export interface TagCobro {
  tagId: string;
  titularId: string;
  tipoTitular: TipoTitular;
  pagadoHasta: Mes | Fecha | null;
  sinCobro: boolean;
  estadoAdmin: EstadoAdmin;
  /** Spec 008 (P-1): lo cubre la cuota de su casa; no se cobra por TAG (422 TAG_CUBIERTO_POR_CASA). */
  cubiertoPorCasa?: boolean;
}

/** La casa que paga la cuota (spec 008, R-2): `unidades.pagado_hasta`. */
export interface CasaCobro {
  unidadId: string;
  pagadoHasta: Mes | Fecha | null;
}

/** Cuota mensual de la casa (spec 008, R-4): meses consecutivos a partir de lo pagado por la casa, como la mensualidad. */
export interface CuotaCasa {
  casa: CasaCobro;
  desde: Mes;
  meses: number;
}

/**
 * Un renglón de cobro por TAG. `mensual`: `desde` es el primer mes que se paga. `anual`: el núcleo calcula su
 * inicio (REQ-59). `ciclo`: el cajero elige `vigenteHasta` (REQ-96); `cicloId` es opcional.
 */
export type RenglonCobro =
  | { esquema: 'mensual'; tag: TagCobro; desde: Mes; meses: number }
  /**
   * Spec 025, T-2 (review #102, B1): `desde`, solo en el borrador congelado de un pago en línea: el primer mes de la anualidad que vio y
   * pagó el residente. Con él la anualidad empieza ahí y debe seguir a lo pagado (o a sus vencidas): si otro pago ya la cubrió,
   * `MES_YA_PAGADO` (la transferencia tardía no se aplica como la anualidad del año siguiente). Sin él (la caja), `inicioAnualidad`.
   */
  | { esquema: 'anual'; tag: TagCobro; desde?: Mes }
  | { esquema: 'ciclo'; tag: TagCobro; vigenteHasta: Fecha; cicloId?: string };

export type TipoExtra = 'nuevo_tag' | 'reposicion' | 'porta_tag';

export interface Extra {
  tipo: TipoExtra;
  cantidad: number;
  tagId?: string;
  /**
   * Spec 033: solo en `porta_tag`: el porta TAG que acompaña a un TAG nuevo del ticket (`extras.portaTagNuevo`). Con la promo
   * `porta_tag_gratis` vigente va en $0 (importe 0, precio de tarifa); el suelto (sin esta marca) nunca. Sin promo se cobra completo y
   * se junta con el suelto en un solo renglón.
   */
  deTagNuevo?: boolean;
  /** Spec 042: solo en `nuevo_tag` y `reposicion` de una entrega: el plástico que no se cobra va en su renglón, en $0. */
  sinCobro?: boolean;
}

/**
 * Descuento libre en pesos (spec 006, R-2): del total o por TAG, siempre con justificación. El cobro con descuento genera
 * una solicitud `descuento_libre` que se aprueba después; el núcleo solo hace la cuenta y aplica los topes (R-3).
 */
export type DescuentoLibre =
  | { alcance: 'total'; centavos: Centavos; motivo?: string }
  | { alcance: 'tags'; porTag: { tagId: string; centavos: Centavos }[]; motivo?: string };

export interface BorradorTicket {
  renglones: RenglonCobro[];
  /** Spec 008: la cuota de la casa del titular (solo en cobro por casa). */
  cuota?: CuotaCasa;
  extras?: Extra[];
  metodo: Metodo;
  requiereFactura?: boolean;
  /** Solo positivo (REQ-62); con motivo obligatorio. */
  ajuste?: { centavos: Centavos; motivo?: string };
  descuento?: DescuentoLibre;
  /** Spec 042: el titular no paga mensualidad (`entregaDe`): entregarle un TAG puede valer $0. */
  entrega?: boolean;
}

export interface ContextoCobro {
  tarifa: Tarifa;
  hoy: Fecha;
  mesesGracia: number;
  diasAviso: number;
  /** Métodos de pago activos de la privada (REQ-124). */
  metodosActivos: readonly Metodo[];
  /** Tope de "Vigente hasta" de un escolar, en meses (`privadas.tope_vigencia_escolar_meses`, 12 por omisión). */
  topeVigenciaEscolarMeses: number;
  /** `privadas.dia_inicio_periodo` (1 a 28; spec 007). */
  diaInicio: number;
  /** `privadas.dias_para_pagar` (spec 017): el corte a SUSPENDER es el día D + N. */
  diasParaPagar: number;
  /** El calendario de cobro activo (SCRUM-92); nulo: corte fijo. */
  calendario: Calendario | null;
  /**
   * Spec 024: métodos de pago con los que la promo del mes de regalo de la privada aplica en `hoy` (`metodosVigentes`); vacío si está
   * apagada o fuera de fechas. Aplica solo si el método del ticket está aquí.
   */
  mesRegalo: readonly MetodoCaja[];
  /** Spec 033: lo mismo con la promo del porta TAG gratis; decide la API, nunca el cliente. */
  portaTagGratis: readonly MetodoCaja[];
}

export interface RenglonCalculado {
  tipo: 'mensual' | 'anual' | 'ciclo' | 'cuota_unidad' | TipoExtra;
  tagId?: string;
  /** Solo en `cuota_unidad` (spec 008). */
  unidadId?: string;
  desdeMes?: Mes;
  hastaMes?: Mes;
  mesesCubiertos?: number;
  mesesCobrados?: number;
  cicloId?: string;
  /** Fecha elegida por el cajero en un renglón de ciclo (REQ-96). */
  vigenteHasta?: Fecha;
  cantidad: number;
  precioUnitarioCentavos: Centavos;
  importeCentavos: Centavos;
  pagadoHastaAnterior: Mes | null;
}

export interface TagResultante {
  tagId: string;
  pagadoHastaAnterior: Mes | null;
  pagadoHastaNuevo: Mes;
  estadoNuevo: EstadoCobranza;
}

/** Cómo queda la casa después del ticket (spec 008); su pagado hasta se espeja en los TAGs que cubre. */
export interface CasaResultante {
  unidadId: string;
  pagadoHastaAnterior: Mes | null;
  pagadoHastaNuevo: Mes;
  estadoNuevo: EstadoCobranza;
}

export interface TicketCalculado {
  renglones: RenglonCalculado[];
  subtotalCentavos: Centavos;
  ajusteCentavos: Centavos;
  descuentoCentavos: Centavos;
  extrasCentavos: Centavos;
  baseIvaCentavos: Centavos;
  ivaBp: number;
  ivaCentavos: Centavos;
  totalCentavos: Centavos;
  tags: TagResultante[];
  /** Solo con cuota de la casa (spec 008). */
  casa?: CasaResultante;
}

/** Meses vencidos de un TAG: del periodo siguiente al pagado hasta al anterior al en curso (REQ-59; spec 007). */
export function mesesVencidos(pagadoHasta: Mes | Fecha | null, hoy: Fecha, diaInicio: number): { desde: Mes; meses: number } | null {
  if (pagadoHasta === null) return null;
  const desde = siguienteMes(normalizarMes(pagadoHasta));
  const meses = diferenciaMeses(desde, periodoDe(hoy, diaInicio));
  return meses > 0 ? { desde, meses } : null;
}

/** La anualidad arranca en el periodo siguiente al pagado hasta, nunca antes del periodo en curso (REQ-59; spec 007). */
export function inicioAnualidad(pagadoHasta: Mes | Fecha | null, hoy: Fecha, diaInicio: number): Mes {
  const mesHoy = periodoDe(hoy, diaInicio);
  if (pagadoHasta === null) return mesHoy;
  const siguiente = siguienteMes(normalizarMes(pagadoHasta));
  return compararMeses(siguiente, mesHoy) > 0 ? siguiente : mesHoy;
}

const anterior = (tag: TagCobro): Mes | null => (tag.pagadoHasta === null ? null : normalizarMes(tag.pagadoHasta));

/** Lanza si el núcleo no cobraría este TAG (cubierto por casa, cancelado o pendiente, sin cobro o visita). */
export function verificarCobrable(tag: TagCobro): void {
  const id = { tagId: tag.tagId };
  if (tag.cubiertoPorCasa) {
    throw new ErrorNegocio('TAG_CUBIERTO_POR_CASA', 'Ese TAG lo cubre la cuota de su casa: se cobra la cuota de la casa, no el TAG.', id);
  }
  if (tag.estadoAdmin !== 'activo') {
    throw new ErrorNegocio('TAG_NO_COBRABLE', 'Un TAG cancelado o pendiente de activar no se cobra por mensualidad.', id);
  }
  if (tag.sinCobro || tag.tipoTitular === 'visita_programada') {
    throw new ErrorNegocio('TAG_SIN_COBRO', 'Ese tipo de TAG no paga mensualidad ni ciclo.', id);
  }
}

/**
 * REQ-61 y REQ-60: los meses son consecutivos a partir del pagado hasta y nunca se repite uno pagado. `id` va en los
 * detalles del error: `{ tagId }` en un TAG, `{ unidadId }` en la cuota de la casa (spec 008).
 */
function verificarConsecutivo(pagadoHasta: Mes | Fecha | null, desde: Mes, id: Record<string, string>): void {
  if (pagadoHasta === null) return;
  const cmp = compararMeses(desde, siguienteMes(normalizarMes(pagadoHasta)));
  if (cmp < 0) {
    throw new ErrorNegocio('MES_YA_PAGADO', 'Ese mes ya está pagado.', { ...id, mes: normalizarMes(desde) });
  }
  if (cmp > 0) {
    throw new ErrorNegocio('ESQUEMA_INVALIDO', 'Los meses pagados deben ser consecutivos al pagado hasta.', id);
  }
}

function cobrarMensual(r: Extract<RenglonCobro, { esquema: 'mensual' }>, tarifa: Tarifa): RenglonCalculado {
  const precio = precioMensual(tarifa, r.tag.tipoTitular);
  if (r.tag.tipoTitular === 'escolar' || precio === null) {
    throw new ErrorNegocio('ESQUEMA_INVALIDO', 'Un escolar se cobra por ciclo escolar, no por mes.', { tagId: r.tag.tagId });
  }
  if (!Number.isInteger(r.meses) || r.meses < 1) {
    throw new ErrorNegocio('ESQUEMA_INVALIDO', 'Los meses a pagar deben ser un entero de 1 o más.', { tagId: r.tag.tagId });
  }
  verificarConsecutivo(r.tag.pagadoHasta, r.desde, { tagId: r.tag.tagId });
  return {
    tipo: 'mensual',
    tagId: r.tag.tagId,
    desdeMes: normalizarMes(r.desde),
    hastaMes: sumarMeses(r.desde, r.meses - 1),
    mesesCubiertos: r.meses,
    mesesCobrados: r.meses,
    cantidad: 1,
    precioUnitarioCentavos: precio,
    importeCentavos: precio * r.meses,
    pagadoHastaAnterior: anterior(r.tag),
  };
}

/** Cuota de la casa (spec 008, R-4): como la mensualidad, con el precio `mensual_unidad` y lo pagado por la casa. */
function cobrarCuota(c: CuotaCasa, tarifa: Tarifa): RenglonCalculado {
  const id = { unidadId: c.casa.unidadId };
  if (!Number.isInteger(c.meses) || c.meses < 1) {
    throw new ErrorNegocio('ESQUEMA_INVALIDO', 'Los meses de cuota deben ser un entero de 1 o más.', id);
  }
  verificarConsecutivo(c.casa.pagadoHasta, c.desde, id);
  const precio = tarifa.mensualUnidad ?? 0;
  return {
    tipo: 'cuota_unidad',
    unidadId: c.casa.unidadId,
    desdeMes: normalizarMes(c.desde),
    hastaMes: sumarMeses(c.desde, c.meses - 1),
    mesesCubiertos: c.meses,
    mesesCobrados: c.meses,
    cantidad: 1,
    precioUnitarioCentavos: precio,
    importeCentavos: precio * c.meses,
    pagadoHastaAnterior: c.casa.pagadoHasta === null ? null : normalizarMes(c.casa.pagadoHasta),
  };
}

function cobrarAnual(
  r: Extract<RenglonCobro, { esquema: 'anual' }>,
  tarifa: Tarifa,
  ctx: ContextoCobro,
  borrador: BorradorTicket,
  encadenada: Mes | null,
): RenglonCalculado {
  let desde: Mes;
  if (r.desde === undefined) {
    desde = inicioAnualidad(r.tag.pagadoHasta, ctx.hoy, ctx.diaInicio);
  } else {
    verificarConsecutivo(encadenada ?? r.tag.pagadoHasta, r.desde, { tagId: r.tag.tagId });
    desde = normalizarMes(r.desde);
  }
  // Spec 024: la anualidad cobra 12; con la promo del mes de regalo vigente, 11 si acepta el método del ticket (por omisión efectivo y
  // transferencia; la tarjeta no, decisión del Chief 2026-12-29). El pago en línea nunca la lleva.
  const cobrados = mesesCobradosAnualidad(borrador.metodo, ctx.mesRegalo);
  return {
    tipo: 'anual',
    tagId: r.tag.tagId,
    desdeMes: desde,
    hastaMes: sumarMeses(desde, MESES_ANUALIDAD - 1),
    mesesCubiertos: MESES_ANUALIDAD,
    mesesCobrados: cobrados,
    cantidad: 1,
    precioUnitarioCentavos: tarifa.mensualResidente,
    importeCentavos: tarifa.mensualResidente * cobrados,
    pagadoHastaAnterior: encadenada ?? anterior(r.tag),
  };
}

/** REQ-96: precio fijo; el cajero elige "Vigente hasta" dentro del rango; el pagado hasta es el periodo de esa fecha (spec 007, D-4). */
function cobrarCiclo(r: Extract<RenglonCobro, { esquema: 'ciclo' }>, tarifa: Tarifa, ctx: ContextoCobro): RenglonCalculado {
  if (r.tag.tipoTitular !== 'escolar') {
    throw new ErrorNegocio('ESQUEMA_INVALIDO', 'El ciclo escolar aplica solo a escolares.', { tagId: r.tag.tagId });
  }
  const { inicio, min, max } = rangoVigenciaEscolar(r.tag.pagadoHasta, ctx.hoy, ctx.topeVigenciaEscolarMeses, ctx.diaInicio);
  if (!esFecha(r.vigenteHasta) || r.vigenteHasta < min || r.vigenteHasta > max) {
    throw new ErrorNegocio('VIGENCIA_INVALIDA', `"Vigente hasta" debe estar entre ${min} y ${max}.`, { tagId: r.tag.tagId, min, max });
  }
  const desde = periodoDe(inicio, ctx.diaInicio);
  const hasta = periodoDe(r.vigenteHasta, ctx.diaInicio);
  return {
    tipo: 'ciclo',
    tagId: r.tag.tagId,
    desdeMes: desde,
    hastaMes: hasta,
    mesesCubiertos: diferenciaMeses(desde, hasta) + 1,
    mesesCobrados: 1,
    cicloId: r.cicloId,
    vigenteHasta: r.vigenteHasta,
    cantidad: 1,
    precioUnitarioCentavos: tarifa.cicloEscolar,
    importeCentavos: tarifa.cicloEscolar,
    pagadoHastaAnterior: anterior(r.tag),
  };
}

/**
 * Renglones de un TAG. Un TAG lleva un solo renglón, salvo la anualidad, que va precedida de las mensualidades
 * vencidas (REQ-59): sin ellas, 422 ADEUDO_PENDIENTE.
 */
function cobrarTag(renglones: RenglonCobro[], ctx: ContextoCobro, borrador: BorradorTicket): RenglonCalculado[] {
  const tag = renglones[0].tag;
  verificarCobrable(tag);
  const mensual = renglones.find((r) => r.esquema === 'mensual');
  const anual = renglones.find((r) => r.esquema === 'anual');
  const permitido = renglones.length === 1 || (renglones.length === 2 && mensual !== undefined && anual !== undefined);
  if (!permitido) throw new ErrorNegocio('ESQUEMA_INVALIDO', 'Un TAG aparece más de una vez en el ticket.', { tagId: tag.tagId });

  if (!anual) return [renglones[0].esquema === 'ciclo' ? cobrarCiclo(renglones[0], ctx.tarifa, ctx) : cobrarMensual(renglones[0] as Extract<RenglonCobro, { esquema: 'mensual' }>, ctx.tarifa)];

  if (tag.tipoTitular !== 'residente') {
    throw new ErrorNegocio('ESQUEMA_INVALIDO', 'La anualidad aplica solo a residentes.', { tagId: tag.tagId });
  }
  // Spec 025, T-2 (follow-up del review #102): con el inicio congelado (el pago en línea fijó `desde` al crearse) no se mide lo vencido
  // contra `hoy`: si el pago se confirma después del día de inicio del periodo, `hoy` ya cuenta un mes más y la misma transferencia daría
  // ADEUDO_PENDIENTE. Basta la continuidad contra lo pagado: las vencidas congeladas arrancan en el siguiente al pagado hasta
  // (`cobrarMensual`) y la anualidad sigue a ellas o al pagado hasta (`cobrarAnual`); si otro pago cubrió algo, MES_YA_PAGADO, y un hueco
  // es ESQUEMA_INVALIDO. La caja nunca congela (el servicio solo pasa `desde` con `en_linea`), así que su regla no cambia.
  if (anual.desde !== undefined) {
    const previa = mensual ? cobrarMensual(mensual, ctx.tarifa) : null;
    return [...(previa ? [previa] : []), cobrarAnual(anual as Extract<RenglonCobro, { esquema: 'anual' }>, ctx.tarifa, ctx, borrador, previa?.hastaMes ?? null)];
  }
  const vencidos = mesesVencidos(tag.pagadoHasta, ctx.hoy, ctx.diaInicio);
  const detalles = { tagId: tag.tagId, ...(vencidos ?? {}) };
  if (vencidos && (!mensual || mensual.meses < vencidos.meses)) {
    throw new ErrorNegocio('ADEUDO_PENDIENTE', 'La anualidad lleva primero los meses vencidos.', detalles);
  }
  if (mensual && (!vencidos || mensual.desde !== vencidos.desde || mensual.meses !== vencidos.meses)) {
    throw new ErrorNegocio('ESQUEMA_INVALIDO', 'Con anualidad solo se cobran como mensualidades los meses vencidos.', detalles);
  }
  const previa = mensual ? cobrarMensual(mensual, ctx.tarifa) : null;
  return [...(previa ? [previa] : []), cobrarAnual(anual as Extract<RenglonCobro, { esquema: 'anual' }>, ctx.tarifa, ctx, borrador, previa?.hastaMes ?? null)];
}

function precioExtra(tarifa: Tarifa, tipo: TipoExtra): Centavos {
  return tipo === 'nuevo_tag' ? tarifa.nuevoTag : tipo === 'reposicion' ? tarifa.reposicion : tarifa.portaTag;
}

const lineaExtra = (e: Extra, precio: Centavos, cantidad: number, importe = precio * cantidad): RenglonCalculado => ({
  tipo: e.tipo,
  tagId: e.tagId,
  cantidad,
  precioUnitarioCentavos: precio,
  importeCentavos: importe,
  pagadoHastaAnterior: null,
});

/**
 * Renglones de porta TAG (spec 033, D-1/D-2). Con la promo vigente y precio de tarifa mayor a cero, los que acompañan a un TAG nuevo
 * (`deTagNuevo`) salen en un renglón con el precio de tarifa y el importe en 0, primero, y el suelto en el suyo, a precio normal:
 * el suelto jamás sale gratis. Sin promo (o con la tarifa en $0, donde no hay nada que regalar) todo va junto en un solo renglón, como
 * antes de la 033.
 */
function lineasPortaTag(extras: Extra[], precio: Centavos, promo: boolean): RenglonCalculado[] {
  const portas = extras.filter((e) => e.tipo === 'porta_tag');
  if (portas.length === 0) return [];
  const deTag = portas.filter((e) => e.deTagNuevo).reduce((s, e) => s + e.cantidad, 0);
  const sueltos = portas.filter((e) => !e.deTagNuevo).reduce((s, e) => s + e.cantidad, 0);
  const base = portas[0];
  if (!promo || precio <= 0 || deTag === 0) return [lineaExtra(base, precio, deTag + sueltos)];
  return [lineaExtra(base, precio, deTag, 0), ...(sueltos > 0 ? [lineaExtra(base, precio, sueltos)] : [])];
}

const suma = (ls: RenglonCalculado[]): Centavos => ls.reduce((s, l) => s + l.importeCentavos, 0);

/**
 * Monto del descuento libre (spec 006, R-3). Nunca topa en silencio: si se pasa, 422 DESCUENTO_EXCEDE con el máximo.
 * `lineasTag` son solo renglones mensual, anual o ciclo (la reposición no cuenta en "por TAG"); `topeTotal` es
 * mensualidades + ajuste + extras antes de IVA. El total final debe quedar > 0 (D-1), así que la base conserva al menos 1 centavo.
 */
function montoDescuento(d: DescuentoLibre | undefined, lineasTag: RenglonCalculado[], topeTotal: Centavos): Centavos {
  if (!d) return 0;
  if (!d.motivo?.trim()) throw new ErrorNegocio('MOTIVO_REQUERIDO', 'El descuento necesita una justificación.');
  const montos = d.alcance === 'total' ? [d.centavos] : d.porTag.map((x) => x.centavos);
  if (montos.length === 0 || montos.some((c) => !Number.isInteger(c) || c < 1)) {
    throw new ErrorNegocio('ESQUEMA_INVALIDO', 'Cada monto de descuento debe ser un entero de 1 centavo o más.');
  }
  if (d.alcance === 'tags') {
    const vistos = new Set<string>();
    for (const x of d.porTag) {
      const propias = lineasTag.filter((l) => l.tagId === x.tagId);
      if (propias.length === 0 || vistos.has(x.tagId)) {
        throw new ErrorNegocio('DESCUENTO_TAG_INVALIDO', 'Cada TAG con descuento debe pagar mensualidad, anualidad o ciclo en este ticket, y una sola vez.', { tagId: x.tagId });
      }
      vistos.add(x.tagId);
      const tope = suma(propias);
      if (x.centavos > tope) throw new ErrorNegocio('DESCUENTO_EXCEDE', 'El descuento del TAG pasa de lo que paga ese TAG.', { tagId: x.tagId, maximoCentavos: tope });
    }
  }
  const total = montos.reduce((s, c) => s + c, 0);
  const maximo = Math.max(0, topeTotal - 1);
  if (total > maximo) throw new ErrorNegocio('DESCUENTO_EXCEDE', 'El descuento no puede dejar el total del ticket en cero.', { maximoCentavos: maximo });
  return total;
}

/**
 * Cuenta de un ticket (REQ-58, REQ-59, REQ-96, REQ-98, D-8). La hace siempre el servidor con esta función.
 * Lanza ErrorNegocio con los códigos de plan.md §Contratos.
 */
export function calcularTicket(borrador: BorradorTicket, ctx: ContextoCobro): TicketCalculado {
  const { tarifa } = ctx;
  const extras = borrador.extras ?? [];
  if (!borrador.entrega) verificarMetodoActivo(borrador.metodo, ctx.metodosActivos);

  if (new Set(borrador.renglones.map((r) => r.tag.titularId)).size > 1) {
    throw new ErrorNegocio('TITULARES_DISTINTOS', 'Un ticket es de un solo titular.');
  }
  const porTag = new Map<string, RenglonCobro[]>();
  for (const r of borrador.renglones) porTag.set(r.tag.tagId, [...(porTag.get(r.tag.tagId) ?? []), r]);
  const lineasPorTag = [...porTag.values()].map((rs) => cobrarTag(rs, ctx, borrador));
  const lineasTag = lineasPorTag.flat();
  const lineaCuota = borrador.cuota ? cobrarCuota(borrador.cuota, tarifa) : null;

  for (const e of extras) {
    if (!Number.isInteger(e.cantidad) || e.cantidad < 1) {
      throw new ErrorNegocio('ESQUEMA_INVALIDO', 'La cantidad de un concepto debe ser un entero de 1 o más.');
    }
  }
  const lineasExtra: RenglonCalculado[] = extras.flatMap((e) => (e.tipo === 'porta_tag' ? [] : [lineaExtra(e, e.sinCobro && borrador.entrega ? 0 : precioExtra(tarifa, e.tipo), e.cantidad)]));
  lineasExtra.push(...lineasPortaTag(extras, tarifa.portaTag, aplicaConMetodo(ctx.portaTagGratis, borrador.metodo)));

  const ajuste = borrador.ajuste?.centavos ?? 0;
  if (ajuste < 0) throw new ErrorNegocio('AJUSTE_NEGATIVO', 'Las rebajas se hacen con un descuento, no con un ajuste negativo.');
  if (ajuste > 0 && !borrador.ajuste?.motivo?.trim()) {
    throw new ErrorNegocio('MOTIVO_REQUERIDO', 'El ajuste necesita un motivo.');
  }

  // La cuota de la casa es mensualidad: solo le aplica el descuento del total (P-12), que tiene como tope todo el ticket.
  const mensualidades = suma(lineasTag) + (lineaCuota?.importeCentavos ?? 0);
  const extrasBruto = suma(lineasExtra);
  const descuento = montoDescuento(borrador.descuento, lineasTag, mensualidades + ajuste + extrasBruto);

  // El descuento resta primero del subtotal (mensualidades + ajuste) y lo que sobre, de los extras; nada queda negativo.
  const descuentoEnSubtotal = Math.min(descuento, mensualidades + ajuste);
  const subtotal = mensualidades + ajuste - descuentoEnSubtotal;
  const extrasTotal = extrasBruto - (descuento - descuentoEnSubtotal);
  const baseIva = subtotal + extrasTotal;
  const iva = borrador.requiereFactura ? ivaCentavos(baseIva, tarifa.ivaBp) : 0;
  const total = baseIva + iva;
  // Spec 042: solo la entrega de un TAG a quien no paga mensualidad puede valer $0, y sin meses: un renglón de servicio en $0 los regalaría.
  const entregaEnCero = borrador.entrega === true && borrador.renglones.length === 0 && !borrador.cuota && extras.some((e) => e.sinCobro);
  if (total < 0 || (total === 0 && !entregaEnCero)) throw new ErrorNegocio('TOTAL_NO_POSITIVO', 'El total del ticket debe ser mayor a cero.');
  if (borrador.entrega && total > 0) verificarMetodoActivo(borrador.metodo, ctx.metodosActivos); // en $0 no hay método que revisar

  const estadoTras = (pagadoHasta: Mes): EstadoCobranza =>
    estadoCobranza({ pagadoHasta, sinCobro: false, hoy: ctx.hoy, mesesGracia: ctx.mesesGracia, diasAviso: ctx.diasAviso, diaInicio: ctx.diaInicio, diasParaPagar: ctx.diasParaPagar, calendario: ctx.calendario });
  return {
    renglones: [...(lineaCuota ? [lineaCuota] : []), ...lineasTag, ...lineasExtra],
    subtotalCentavos: subtotal,
    ajusteCentavos: ajuste,
    descuentoCentavos: descuento,
    extrasCentavos: extrasTotal,
    baseIvaCentavos: baseIva,
    ivaBp: tarifa.ivaBp,
    ivaCentavos: iva,
    totalCentavos: total,
    tags: lineasPorTag.map((ls) => ({
      tagId: ls[0].tagId as string,
      pagadoHastaAnterior: ls[0].pagadoHastaAnterior,
      pagadoHastaNuevo: ls[ls.length - 1].hastaMes as Mes,
      estadoNuevo: estadoCobranza({
        pagadoHasta: ls[ls.length - 1].hastaMes as Mes,
        sinCobro: false,
        hoy: ctx.hoy,
        mesesGracia: ctx.mesesGracia,
        diasAviso: ctx.diasAviso,
        diaInicio: ctx.diaInicio,
        diasParaPagar: ctx.diasParaPagar,
        calendario: ctx.calendario,
      }),
    })),
    ...(lineaCuota
      ? { casa: { unidadId: lineaCuota.unidadId as string, pagadoHastaAnterior: lineaCuota.pagadoHastaAnterior, pagadoHastaNuevo: lineaCuota.hastaMes as Mes, estadoNuevo: estadoTras(lineaCuota.hastaMes as Mes) } }
      : {}),
  };
}
