import type { Centavos } from './dinero';
import { ErrorNegocio } from './errores';
import { compararMeses, diferenciaMeses, normalizarMes, sumarMeses, type Fecha, type Mes } from './meses';

/*
 * Reembolso sugerido al aprobar una suspensión (spec 019, T-0 complementario). Núcleo puro, en centavos enteros.
 * - Meses no usados: (H, P], donde H es el periodo en curso (cuenta como usado) y P el pagado hasta del TAG o de la casa.
 * - Cada mes no usado sale del renglón del ticket vigente que lo cubre (si dos lo cubren, el ticket más reciente). Un mes sin
 *   renglón (prepago importado, o meses que llegaron por el espejo de la casa) vale 0: se arregla fuera del sistema (P3).
 * - Lo pagado por mes de un renglón = su importe, neto de su parte del descuento, con IVA si el ticket lo cobró, entre
 *   `meses_cubiertos`, redondeado hacia abajo. Así cuentan los renglones (verificado contra `core/ticket.ts`):
 *   · `mensual` y `cuota_unidad`: importe = precio × meses y cubiertos = meses: el precio mensual.
 *   · `anual`: cubre 12 meses y cobra `anualidad_meses_cobrados` (11 con la bonificación; 12 con tarjeta): el mes bonificado se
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

/** Lo que decide quien aprueba: `montoCentavos` 0 = sin reembolso; `sugeridoCentavos` es el que vio (control de concurrencia). */
export interface DecisionReembolso {
  montoCentavos: Centavos;
  metodo?: MetodoReembolso | null;
  sugeridoCentavos: Centavos;
}

/**
 * Valida la decisión contra el sugerido recalculado al aprobar. Devuelve el reembolso a registrar (nulo = sin reembolso).
 * - Sin decisión y sugerido > 0: 422 `REEMBOLSO_REQUERIDO` (hay que decidir explícitamente: monto, o 0 para no reembolsar).
 * - El sugerido que vio no es el de ahora (p. ej. se cobró o se anuló un ticket mientras tanto): 409 `SUGERIDO_CAMBIO`.
 * - Monto mayor que el sugerido: 422 `REEMBOLSO_EXCEDE` (el tope es el sugerido, que ya topa en lo pagado).
 * - Monto > 0 sin método: 422 `METODO_REQUERIDO`.
 */
export function decidirReembolso(sugerido: Centavos, d: DecisionReembolso | null | undefined): { montoCentavos: Centavos; metodo: MetodoReembolso } | null {
  if (d === null || d === undefined) {
    if (sugerido > 0) throw new ErrorNegocio('REEMBOLSO_REQUERIDO', 'Decide el reembolso: el monto a devolver, o 0 para aprobar sin reembolso.', { sugeridoCentavos: sugerido });
    return null;
  }
  if (!Number.isSafeInteger(d.montoCentavos) || d.montoCentavos < 0 || !Number.isSafeInteger(d.sugeridoCentavos) || d.sugeridoCentavos < 0) {
    throw new ErrorNegocio('MONTO_INVALIDO', 'Los montos van en centavos enteros no negativos.');
  }
  if (d.sugeridoCentavos !== sugerido) {
    throw new ErrorNegocio('SUGERIDO_CAMBIO', 'El reembolso sugerido cambió mientras revisabas. Revisa el nuevo antes de aprobar.', { sugeridoCentavos: sugerido, declaradoCentavos: d.sugeridoCentavos });
  }
  if (d.montoCentavos > sugerido) {
    throw new ErrorNegocio('REEMBOLSO_EXCEDE', 'El reembolso no puede pasar del sugerido.', { maximoCentavos: sugerido });
  }
  if (d.montoCentavos === 0) return null;
  if (!d.metodo || !METODOS_REEMBOLSO.includes(d.metodo)) throw new ErrorNegocio('METODO_REQUERIDO', 'Elige cómo se devuelve: efectivo o transferencia.');
  return { montoCentavos: d.montoCentavos, metodo: d.metodo };
}

function derivado(campo: string, x: number): void {
  if (!Number.isSafeInteger(x) || x < 0) throw new RangeError(`${campo} no es un entero de centavos no negativo: ${x}`);
}
