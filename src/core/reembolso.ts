import type { Centavos } from './dinero';
import { ErrorNegocio } from './errores';
import { compararMeses, diferenciaMeses, normalizarMes, sumarMeses, type Fecha, type Mes } from './meses';
import type { Metodo } from './tipos';

/*
 * Reembolso sugerido al aprobar una suspensión (spec 019, T-0 complementario). Núcleo puro, en centavos enteros.
 * - Meses no usados: (H, P], donde H es el periodo en curso (cuenta como usado) y P el pagado hasta del TAG o de la casa.
 * - Cada mes no usado sale del renglón del ticket vigente que lo cubre (si dos lo cubren, el ticket más reciente). Un mes sin
 *   renglón (prepago importado, o meses que llegaron por el espejo de la casa) vale 0: se arregla fuera del sistema (P3).
 * - Lo pagado por mes de un renglón = su importe, neto de su parte del descuento, con IVA si el ticket lo cobró, entre
 *   `meses_cubiertos`, redondeado hacia abajo. Así cuentan los renglones (verificado contra `core/ticket.ts`):
 *   · `mensual` y `cuota_unidad`: importe = precio × meses y cubiertos = meses: el precio mensual.
 *   · `anual`: cubre 12 meses y cobra `meses_cobrados` (11 con la promo del mes de regalo, spec 024; 12 sin ella o en línea): el mes de regalo se
 *     reparte entre los 12 (importe / 12), no se devuelve un mes que no se pagó.
 *   · `ciclo`: precio fijo por todo el rango `desde..hasta` (cobrados = 1): importe / meses cubiertos.
 * - Parte del descuento (spec 006): `alcance: 'tags'` reparte el descuento del TAG entre sus renglones del ticket en proporción a su
 *   importe; `alcance: 'total'` (o un descuento sin detalle) lo reparte entre todas las mensualidades más el ajuste, que es de
 *   donde lo resta `calcularTicket` (subtotal primero).
 */

export type TipoRenglonReembolsable = 'mensual' | 'anual' | 'ciclo' | 'cuota_unidad';
export const RENGLONES_REEMBOLSABLES: readonly TipoRenglonReembolsable[] = ['mensual', 'anual', 'ciclo', 'cuota_unidad'];

export interface RenglonReembolsable {
  tipo: TipoRenglonReembolsable;
  tagId: string | null;
  unidadId: string | null;
  desdeMes: Mes | Fecha;
  hastaMes: Mes | Fecha;
  mesesCubiertos: number;
  importeCentavos: Centavos;
}

export interface TicketReembolsable {
  id: string;
  folio: number | null;
  /** Instante del cobro (ISO 8601): ordena cuál ticket es más reciente. */
  en: string;
  ajusteCentavos: Centavos;
  descuentoCentavos: Centavos;
  /** `tickets.descuento_detalle`; nulo sin descuento libre (un descuento sin detalle cuenta como del total). */
  descuento: { alcance: 'total' } | { alcance: 'tags'; tags: readonly { tagId: string; centavos: Centavos }[] } | null;
  ivaBp: number;
  ivaCentavos: Centavos;
  /** El método del ticket: lo pagado `en_linea` vuelve a la tarjeta por Openpay, nunca en efectivo (T-0 019 de devoluciones en línea). */
  metodo: Metodo;
  /** Sus renglones de mensualidad (los de `RENGLONES_REEMBOLSABLES`), de todos sus TAGs o casas: el descuento se reparte entre ellos. */
  renglones: readonly RenglonReembolsable[];
}

export type ObjetivoReembolso = { tagId: string } | { unidadId: string };

export interface DesgloseReembolso {
  ticketId: string;
  folio: number | null;
  en: string;
  tipo: TipoRenglonReembolsable;
  desde: Mes;
  hasta: Mes;
  meses: number;
  porMesCentavos: Centavos;
  subtotalCentavos: Centavos;
}

export interface SugeridoReembolso {
  /** Primer y último mes no usado; nulos si no hay. */
  desde: Mes | null;
  hasta: Mes | null;
  meses: number;
  /** Meses no usados sin renglón de ticket (valen 0). */
  mesesSinTicket: number;
  centavos: Centavos;
  /** Por renglón y en orden de mes. */
  desglose: DesgloseReembolso[];
  /** Los tickets del desglose, sin repetir y en orden de mes. */
  ticketIds: string[];
}

const objetivoDe = (o: ObjetivoReembolso, r: RenglonReembolsable): boolean =>
  'tagId' in o ? r.tagId === o.tagId && r.tipo !== 'cuota_unidad' : r.unidadId === o.unidadId && r.tipo === 'cuota_unidad';

/** Lo pagado por mes del renglón: importe × (parte sin descuento) × (1 + IVA) / meses cubiertos, hacia abajo (aritmética exacta). */
export function pagadoPorMes(ticket: TicketReembolsable, r: RenglonReembolsable): Centavos {
  derivado('importeCentavos', r.importeCentavos);
  if (!Number.isSafeInteger(r.mesesCubiertos) || r.mesesCubiertos < 1) throw new RangeError(`mesesCubiertos inválido: ${r.mesesCubiertos}`);
  let num = BigInt(r.importeCentavos);
  let den = 1n;
  const d = ticket.descuento;
  if (d?.alcance === 'tags') {
    const propio = d.tags.find((x) => x.tagId === r.tagId)?.centavos ?? 0;
    const delTag = ticket.renglones.filter((x) => x.tagId === r.tagId && x.tipo !== 'cuota_unidad').reduce((s, x) => s + x.importeCentavos, 0);
    if (propio > 0 && delTag > 0) {
      num *= BigInt(Math.max(0, delTag - propio));
      den *= BigInt(delTag);
    }
  } else if (ticket.descuentoCentavos > 0) {
    const base = ticket.renglones.reduce((s, x) => s + x.importeCentavos, 0) + ticket.ajusteCentavos;
    if (base > 0) {
      num *= BigInt(base - Math.min(ticket.descuentoCentavos, base));
      den *= BigInt(base);
    }
  }
  if (ticket.ivaCentavos > 0) {
    num *= BigInt(10_000 + ticket.ivaBp);
    den *= 10_000n;
  }
  den *= BigInt(r.mesesCubiertos);
  return Number(num / den);
}

/**
 * El sugerido para `objetivo` (un TAG o una casa) con pagado hasta `pagadoHasta` (P) en el periodo `periodoHoy` (H). `tickets` son los
 * tickets VIGENTES con algún renglón del objetivo (quien llama filtra el estado).
 */
export function sugerirReembolso(
  objetivo: ObjetivoReembolso,
  pagadoHasta: Mes | Fecha | null,
  periodoHoy: Mes,
  tickets: readonly TicketReembolsable[],
): SugeridoReembolso {
  const vacio: SugeridoReembolso = { desde: null, hasta: null, meses: 0, mesesSinTicket: 0, centavos: 0, desglose: [], ticketIds: [] };
  if (pagadoHasta === null) return vacio;
  const p = normalizarMes(pagadoHasta);
  const meses = diferenciaMeses(periodoHoy, p);
  if (meses <= 0) return vacio;

  // Los renglones del objetivo, del ticket más reciente al más antiguo: el primero que cubre un mes es el que lo pagó.
  const candidatos = tickets
    .flatMap((t) => t.renglones.filter((r) => objetivoDe(objetivo, r) && r.mesesCubiertos >= 1).map((r) => ({ t, r, desde: normalizarMes(r.desdeMes), hasta: normalizarMes(r.hastaMes) })))
    .sort((a, b) => (a.t.en === b.t.en ? (b.t.folio ?? 0) - (a.t.folio ?? 0) : a.t.en < b.t.en ? 1 : -1));

  const desglose: DesgloseReembolso[] = [];
  let mesesSinTicket = 0;
  for (let i = 1; i <= meses; i++) {
    const mes = sumarMeses(periodoHoy, i);
    const c = candidatos.find((x) => compararMeses(x.desde, mes) <= 0 && compararMeses(mes, x.hasta) <= 0);
    if (!c) {
      mesesSinTicket++;
      continue;
    }
    const ultimo = desglose.at(-1);
    if (ultimo && ultimo.ticketId === c.t.id && ultimo.tipo === c.r.tipo && sumarMeses(ultimo.hasta, 1) === mes && ultimo.porMesCentavos === pagadoPorMes(c.t, c.r)) {
      ultimo.hasta = mes;
      ultimo.meses++;
      ultimo.subtotalCentavos += ultimo.porMesCentavos;
      continue;
    }
    const porMes = pagadoPorMes(c.t, c.r);
    desglose.push({ ticketId: c.t.id, folio: c.t.folio, en: c.t.en, tipo: c.r.tipo, desde: mes, hasta: mes, meses: 1, porMesCentavos: porMes, subtotalCentavos: porMes });
  }
  return {
    desde: sumarMeses(periodoHoy, 1),
    hasta: p,
    meses,
    mesesSinTicket,
    centavos: desglose.reduce((s, x) => s + x.subtotalCentavos, 0),
    desglose,
    ticketIds: [...new Set(desglose.map((x) => x.ticketId))],
  };
}

export type MetodoReembolso = 'efectivo' | 'transferencia';
export const METODOS_REEMBOLSO: readonly MetodoReembolso[] = ['efectivo', 'transferencia'];

/** El reporte 012 suma también las devoluciones a la tarjeta («Reembolsos · En línea»); la caja y el corte no (T-0 019, Q1). */
export type MetodoReembolsoReporte = MetodoReembolso | 'en_linea';
export const METODOS_REEMBOLSO_REPORTE: readonly MetodoReembolsoReporte[] = ['efectivo', 'transferencia', 'en_linea'];

/*
 * Devoluciones en línea (T-0 019, decisión del Chief del 2026-12-20): lo pagado en línea vuelve a la tarjeta por Openpay, nunca sale de la
 * caja. El sugerido se parte en caja (los tickets en efectivo, tarjeta o transferencia, igual que antes) y en línea (los tickets
 * `en_linea`, con tope por cargo). Una parte en línea retenida (contracargo, reembolso fuera de keyloop, una devolución previa retenida)
 * vale 0: se resuelve fuera del sistema (Q3, Q4).
 */

/** Lo que se sabe del pago en línea de un ticket `en_linea` (lo lee quien llama, con el pago ya bloqueado al aprobar). */
export interface CargoEnLinea {
  ticketId: string;
  pagoId: string;
  /** El total congelado del pago. */
  totalCentavos: Centavos;
  /** Σ de las devoluciones previas de ese pago que no quedaron retenidas (pendiente + hecha). */
  devueltoCentavos: Centavos;
  /** Contracargo, reembolso fuera de keyloop, una devolución previa retenida o el pago ya no está aplicado: esa parte va en 0. */
  retenido: boolean;
  /** Por qué está retenido (el primero que aplique, en ese orden); nulo si no lo está. Sin él, un retenido cuenta como `pago_no_aplicado`. */
  motivoRetenido?: MotivoRetenido | null;
}

/**
 * Por qué la parte en línea de un ticket no se devuelve por el sistema: el cargo tiene un contracargo, un reembolso fuera de keyloop, una
 * devolución previa retenida, o el pago no está `aplicado` (o no se encontró).
 */
export type MotivoRetenido = 'contracargo' | 'reembolsado_fuera' | 'devolucion_retenida' | 'pago_no_aplicado';
export const MOTIVOS_RETENIDO: readonly MotivoRetenido[] = ['contracargo', 'reembolsado_fuera', 'devolucion_retenida', 'pago_no_aplicado'];

/**
 * Por qué un cargo en línea está retenido, a partir de sus banderas (`PagosDb.cargosEnLinea`): gana el primero que aplique en el orden de
 * `MOTIVOS_RETENIDO` (una alerta `CONTRACARGO`, una `REEMBOLSADO_FUERA`, una devolución previa retenida, el pago no `aplicado`); nulo si
 * ninguno.
 */
export function motivoRetenido(f: { contracargo: boolean; fuera: boolean; retenida: boolean; estado: string }): MotivoRetenido | null {
  if (f.contracargo) return 'contracargo';
  if (f.fuera) return 'reembolsado_fuera';
  if (f.retenida) return 'devolucion_retenida';
  if (f.estado !== 'aplicado') return 'pago_no_aplicado';
  return null;
}

export interface DesglosePartido extends DesgloseReembolso {
  metodo: Metodo;
  /** Solo en `en_linea`: la parte no se devuelve por el sistema (vale 0 en `enLineaCentavos`). */
  retenido: boolean;
  /** Por qué está retenido; nulo si no lo está. */
  motivoRetenido: MotivoRetenido | null;
}

/** El tope de lo que se puede devolver a un cargo: min(Σ de sus renglones no retenidos, total del pago − lo ya devuelto). */
export interface TopeEnLinea {
  pagoId: string;
  ticketId: string;
  sugeridoCentavos: Centavos;
}

export interface SugeridoPartido extends Omit<SugeridoReembolso, 'desglose'> {
  /** `centavos` = `cajaCentavos` + `enLineaCentavos`: el total que el sistema sugiere devolver. */
  cajaCentavos: Centavos;
  enLineaCentavos: Centavos;
  desglose: DesglosePartido[];
  /** Los cargos con algo que devolver, con su tope (en el orden de `cargos`). */
  porCargo: TopeEnLinea[];
  /** Los tickets de la parte de caja (los de `reembolsos.ticket_ids`). */
  ticketIdsCaja: string[];
}

/** Parte el sugerido en caja y en línea, con el tope por cargo y la parte retenida en 0. */
export function partirSugerido(s: SugeridoReembolso, tickets: readonly TicketReembolsable[], cargos: readonly CargoEnLinea[]): SugeridoPartido {
  const desglose: DesglosePartido[] = s.desglose.map((d) => {
    const metodo = tickets.find((t) => t.id === d.ticketId)?.metodo;
    if (!metodo) throw new RangeError(`El ticket ${d.ticketId} del desglose no está entre los tickets.`);
    const cargo = metodo === 'en_linea' ? cargos.find((c) => c.ticketId === d.ticketId) : undefined;
    const retenido = metodo === 'en_linea' && (!cargo || cargo.retenido);
    return { ...d, metodo, retenido, motivoRetenido: retenido ? (cargo?.motivoRetenido ?? 'pago_no_aplicado') : null };
  });
  const caja = desglose.filter((d) => d.metodo !== 'en_linea').reduce((x, d) => x + d.subtotalCentavos, 0);
  const porCargo: TopeEnLinea[] = [];
  for (const c of cargos) {
    if (c.retenido) continue;
    derivado('totalCentavos', c.totalCentavos);
    derivado('devueltoCentavos', c.devueltoCentavos);
    const bruto = desglose.filter((d) => d.ticketId === c.ticketId && d.metodo === 'en_linea' && !d.retenido).reduce((x, d) => x + d.subtotalCentavos, 0);
    const tope = Math.min(bruto, Math.max(0, c.totalCentavos - c.devueltoCentavos));
    if (tope > 0) porCargo.push({ pagoId: c.pagoId, ticketId: c.ticketId, sugeridoCentavos: tope });
  }
  const enLinea = porCargo.reduce((x, c) => x + c.sugeridoCentavos, 0);
  return {
    ...s, desglose, centavos: caja + enLinea, cajaCentavos: caja, enLineaCentavos: enLinea, porCargo,
    ticketIdsCaja: [...new Set(desglose.filter((d) => d.metodo !== 'en_linea').map((d) => d.ticketId))],
  };
}

/** Una devolución a la tarjeta: cuánto vuelve a un cargo y su tope. */
export interface DevolucionRepartida extends TopeEnLinea {
  montoCentavos: Centavos;
}

/**
 * Reparte `monto` de la parte en línea entre los cargos, LIFO por mes: primero el último mes no usado, hacia atrás, cada cargo hasta su tope.
 * Con `monto` = `enLineaCentavos` cada cargo recibe su tope. Solo los cargos con monto > 0, en el orden de `porCargo`.
 */
export function repartirEnLinea(p: SugeridoPartido, monto: Centavos): DevolucionRepartida[] {
  derivado('monto', monto);
  if (monto > p.enLineaCentavos) throw new RangeError(`La parte en línea (${monto}) pasa de su sugerido (${p.enLineaCentavos}).`);
  const asignado = new Map<string, number>(p.porCargo.map((c) => [c.pagoId, 0]));
  let falta = monto;
  const filas = p.desglose.filter((d) => d.metodo === 'en_linea' && !d.retenido).sort((a, b) => compararMeses(b.hasta, a.hasta));
  for (const d of filas) {
    if (falta === 0) break;
    const c = p.porCargo.find((x) => x.ticketId === d.ticketId);
    if (!c) continue;
    const toma = Math.min(d.subtotalCentavos, c.sugeridoCentavos - (asignado.get(c.pagoId) as number), falta);
    if (toma <= 0) continue;
    asignado.set(c.pagoId, (asignado.get(c.pagoId) as number) + toma);
    falta -= toma;
  }
  return p.porCargo.map((c) => ({ ...c, montoCentavos: asignado.get(c.pagoId) as number })).filter((c) => c.montoCentavos > 0);
}

/**
 * Lo que decide quien aprueba: `montoCentavos` + `metodo` son la parte de caja (0 = sin reembolso en caja); `enLineaCentavos`, la parte
 * que vuelve a la tarjeta (obligatoria si el sugerido en línea es > 0; 0 = no devolverla); `sugeridoCentavos` es el total que vio
 * (control de concurrencia).
 */
export interface DecisionReembolso {
  montoCentavos: Centavos;
  metodo?: MetodoReembolso | null;
  sugeridoCentavos: Centavos;
  enLineaCentavos?: Centavos | null;
}

export interface ReembolsoDecidido {
  caja: { montoCentavos: Centavos; metodo: MetodoReembolso } | null;
  enLineaCentavos: Centavos;
}

type Partes = Pick<SugeridoPartido, 'centavos' | 'cajaCentavos' | 'enLineaCentavos'>;

/**
 * Valida la decisión contra el sugerido recalculado al aprobar. Devuelve lo que se registra (nulo = sin reembolso ni devolución).
 * - Sin decisión y sugerido > 0: 422 `REEMBOLSO_REQUERIDO` (hay que decidir explícitamente: monto, o 0 para no reembolsar). También si
 *   hay parte en línea y no viene `enLineaCentavos`.
 * - El sugerido que vio no es el de ahora (p. ej. se cobró o se anuló un ticket mientras tanto): 409 `SUGERIDO_CAMBIO`.
 * - Una parte mayor que su sugerido: 422 `REEMBOLSO_EXCEDE` (la de en línea con `parte: 'en_linea'`).
 * - Monto de caja > 0 sin método: 422 `METODO_REQUERIDO`.
 */
export function decidirReembolso(sugerido: Partes, d: DecisionReembolso | null | undefined): ReembolsoDecidido | null {
  const partes = { sugeridoCentavos: sugerido.centavos, cajaCentavos: sugerido.cajaCentavos, enLineaCentavos: sugerido.enLineaCentavos };
  if (d === null || d === undefined) {
    if (sugerido.centavos > 0) throw new ErrorNegocio('REEMBOLSO_REQUERIDO', 'Decide el reembolso: el monto a devolver, o 0 para aprobar sin reembolso.', partes);
    return null;
  }
  const enLinea = d.enLineaCentavos ?? null;
  const entero = (x: number) => Number.isSafeInteger(x) && x >= 0;
  if (!entero(d.montoCentavos) || !entero(d.sugeridoCentavos) || (enLinea !== null && !entero(enLinea))) {
    throw new ErrorNegocio('MONTO_INVALIDO', 'Los montos van en centavos enteros no negativos.');
  }
  if (d.sugeridoCentavos !== sugerido.centavos) {
    throw new ErrorNegocio('SUGERIDO_CAMBIO', 'El reembolso sugerido cambió mientras revisabas. Revisa el nuevo antes de aprobar.', { sugeridoCentavos: sugerido.centavos, declaradoCentavos: d.sugeridoCentavos });
  }
  if (enLinea === null && sugerido.enLineaCentavos > 0) {
    throw new ErrorNegocio('REEMBOLSO_REQUERIDO', 'Decide la parte pagada en línea: el monto que vuelve a la tarjeta, o 0 para no devolverla.', partes);
  }
  if (d.montoCentavos > sugerido.cajaCentavos) {
    throw new ErrorNegocio('REEMBOLSO_EXCEDE', 'El reembolso no puede pasar del sugerido.', { maximoCentavos: sugerido.cajaCentavos });
  }
  if ((enLinea ?? 0) > sugerido.enLineaCentavos) {
    throw new ErrorNegocio('REEMBOLSO_EXCEDE', 'La devolución a la tarjeta no puede pasar de lo sugerido en línea.', { parte: 'en_linea', maximoCentavos: sugerido.enLineaCentavos });
  }
  if (d.montoCentavos > 0 && (!d.metodo || !METODOS_REEMBOLSO.includes(d.metodo))) throw new ErrorNegocio('METODO_REQUERIDO', 'Elige cómo se devuelve: efectivo o transferencia.');
  if (d.montoCentavos === 0 && (enLinea ?? 0) === 0) return null;
  return { caja: d.montoCentavos > 0 ? { montoCentavos: d.montoCentavos, metodo: d.metodo as MetodoReembolso } : null, enLineaCentavos: enLinea ?? 0 };
}

function derivado(campo: string, x: number): void {
  if (!Number.isSafeInteger(x) || x < 0) throw new RangeError(`${campo} no es un entero de centavos no negativo: ${x}`);
}
