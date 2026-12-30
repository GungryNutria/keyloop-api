import { ErrorApi } from '../../comun/error-api';
import { periodoQueVence, venceEl } from '../../core/fechas-cobranza';
import { compararMeses, sumarDias, sumarMeses, type Fecha, type Mes } from '../../core/meses';
import type { Metodo } from '../../core/tipos';
import type { BorradorCon, PropuestaDto, VistaPreviaDto } from '../cobro/cobro.dto';
import { borradorDeAdeudo } from '../residente/adeudo';
import type { APagarDto, GrupoAPagarDto, OpcionAnualDto, RenglonAPagarDto } from './pagos-en-linea.dto';

/**
 * Lo que el titular paga en línea (spec 020 F2, el Pagar del portal). Vive aparte de los recordatorios (021) para que el pago no dependa
 * de ellos; el aviso 1 (`recordatorios/monto.ts#borradorDelAviso`) arma lo que vence con las mismas piezas de aquí, así que el Pagar, el
 * aviso y la propuesta de la caja dicen la misma cantidad (REQ-60, decisión del Chief del 2026-12-19).
 */

export const alCorriente = (estado: string) => estado === 'OK' || estado === 'AVISAR';

/**
 * Los renglones por TAG que la caja cobraría para el periodo que vence, en el orden de la propuesta: lo que deben (como
 * `GET /residente/adeudo`) y una mensualidad de cada TAG al corriente que vence en `periodo`. Decisión del Chief (2026-12-19): el TAG por
 * vencer va junto al moroso, igual que en la propuesta de la caja (`core/propuesta.ts#proponerCobro`).
 */
export function renglonesDelPeriodo<M extends Metodo>(propuesta: PropuestaDto, periodo: Mes, metodo: M): BorradorCon<M>['renglones'] {
  const debe = new Map((borradorDeAdeudo(propuesta, metodo)?.renglones ?? []).map((r) => [r.tagId, r]));
  return propuesta.renglones.flatMap((r) => {
    const adeudo = debe.get(r.tagId);
    if (adeudo) return [adeudo];
    return r.esquema === 'mensual' && alCorriente(r.estadoActual) && r.desdeMes === periodo ? [{ tagId: r.tagId, esquema: 'mensual' as const, desde: periodo, meses: 1 }] : [];
  });
}

/**
 * Al seguir una división (spec 025, Q-3 B): quita la mensualidad que aparece solo porque un pago anterior dejó al TAG al corriente; el pago
 * siguiente cobra lo anunciado y esa se ofrece después. `pagado`: tagId → último mes que cubrieron los pagos ya hechos de la división.
 * Se queda lo que se debe, el TAG con anualidad elegida y el mes que ya se había cubierto y volvió a faltar (cambió de verdad). La cuota de
 * la casa no entra: en una privada por casa no hay división.
 */
export function sinLoNuevoDeLoPagado<M extends Metodo>(borrador: BorradorCon<M>, propuesta: PropuestaDto, pagado: Readonly<Record<string, Mes>>, anual: readonly string[]): BorradorCon<M> {
  const debe = new Set((borradorDeAdeudo(propuesta, borrador.metodo)?.renglones ?? []).map((r) => r.tagId));
  const renglones = borrador.renglones.filter((r) => {
    const hasta = r.tagId ? pagado[r.tagId] : undefined;
    return hasta === undefined || !r.desde || debe.has(r.tagId) || anual.includes(r.tagId as string) || compararMeses(r.desde, hasta) <= 0;
  });
  return { ...borrador, renglones };
}

/** La cuota de la casa que vence en `periodo` (la del aviso 1 de casa): una mensualidad si la casa está al corriente y le toca ese periodo. */
export function cuotaQueVence(propuesta: PropuestaDto, periodo: Mes): { desde: Mes; meses: 1 } | undefined {
  const c = propuesta.cuotaCasa;
  return c && alCorriente(c.estadoActual) && c.desdeMes === periodo ? { desde: periodo, meses: 1 } : undefined;
}

/**
 * Para el Pagar del portal (020 F2; decisión del Chief N-b): hoy está dentro de los días de aviso del periodo que vence, la misma ventana
 * del aviso 1 (`recordatorios/seleccion.ts#avisosDe`): de `venceEl` − `avisoVenceDias` a `venceEl`, inclusive. Fuera de ella no dice «Por
 * vencer» sino «Estás al corriente» con [Adelantar]. `periodoQueVence` garantiza que hoy nunca pasa de `venceEl`.
 */
export function enAvisoDeVence(hoy: Fecha, diaInicio: number, avisoVenceDias: number): boolean {
  return hoy >= sumarDias(venceEl(sumarMeses(periodoQueVence(hoy, diaInicio), -1), diaInicio), -avisoVenceDias);
}

/** Cómo se ve lo que el titular puede pagar en línea. */
export type VarianteAPagar = 'debe' | 'por_vencer' | 'al_corriente';

export interface APagar<M extends Metodo = Metodo> {
  variante: VarianteAPagar;
  /** El borrador para `vistaPrevia`; nulo si está al corriente y no hay nada que ofrecer (ya pagó el periodo que vence). */
  borrador: BorradorCon<M> | null;
  /** Al corriente sin monto: el primer periodo que le falta pagar ("Tu siguiente pago es <mes>"). */
  siguiente: Mes | null;
}

/**
 * Lo que el titular paga en línea («lo mismo que el aviso»), anclado a `periodo` (`periodoQueVence` de hoy), con `metodo` (`en_linea` en
 * el Pagar; la anualidad no entra, así que el método no cambia ningún importe):
 * - lo por vencer es EXACTAMENTE el aviso 1 de ese periodo (sus TAGs más la cuota de su casa): el mismo total que el aviso;
 * - `debe`: el adeudo (como `GET /residente/adeudo`, TAGs y casa) más lo por vencer;
 * - `por_vencer`: sin adeudo, lo por vencer (algo en AVISAR de `periodo`) y `enAviso` (hoy en los días de aviso, `enAvisoDeVence`);
 * - `al_corriente`: lo demás. Con lo del periodo que vence (antes de los días de aviso, o en OK) se ofrece esa mensualidad (Adelantar); si
 *   ya está pagado más allá, ningún monto (`siguiente` dice desde cuándo le toca).
 * Sin parciales ni anualidad. Nulo si no hay nada que cobrar ni que mostrar.
 */
export function borradorAPagar<M extends Metodo>(propuesta: PropuestaDto, periodo: Mes, metodo: M, enAviso: boolean): APagar<M> | null {
  const adeudo = borradorDeAdeudo(propuesta, metodo);
  const renglones = renglonesDelPeriodo(propuesta, periodo, metodo);
  const c = propuesta.cuotaCasa;
  const casa = cuotaQueVence(propuesta, periodo);
  const cuotaCasa = adeudo?.cuotaCasa ?? casa;
  const borrador: BorradorCon<M> | null = renglones.length > 0 || cuotaCasa ? { titularId: propuesta.titularId, renglones, ...(cuotaCasa ? { cuotaCasa } : {}), metodo } : null;
  if (adeudo) return { variante: 'debe', borrador, siguiente: null };
  if (borrador) {
    const avisar = propuesta.renglones.some((r) => r.estadoActual === 'AVISAR' && r.desdeMes === periodo) || (casa !== undefined && c?.estadoActual === 'AVISAR');
    return { variante: avisar && enAviso ? 'por_vencer' : 'al_corriente', borrador, siguiente: null };
  }
  const pendientes = [
    ...propuesta.renglones.filter((r) => r.esquema === 'mensual' && alCorriente(r.estadoActual) && r.desdeMes !== null).map((r) => r.desdeMes as string),
    ...(c && alCorriente(c.estadoActual) ? [c.desdeMes] : []),
  ].sort(compararMeses);
  return pendientes.length > 0 ? { variante: 'al_corriente', borrador: null, siguiente: pendientes[0] } : null;
}

/** Lo que se debe (como `GET /residente/adeudo`); OK y AVISAR van «por vencer». */
const DEBE = new Set(['MOROSO', 'SUSPENDER', 'SIN_PAGO']);

/** El estado actual y, si está en MOROSO, el último día para pagar de un renglón: por TAG (`tagId`) o de la casa (`null`). */
export type EstadoDeRenglon = (tagId: string | null) => { estadoCobranza: RenglonAPagarDto['estadoCobranza']; ultimoDiaPago: string | null };

/** Lo que el Pagar sabe de la selección (spec 025, T-2): la división en pagos y la opción de anualidad de cada TAG elegible. */
export interface SeleccionAPagar {
  /** Los pagos en que se divide la selección (`dividirPorTope`); el primero es el que crea el POST. */
  grupos: readonly GrupoPago[];
  /** tagId → su opción de anualidad (solo los TAGs elegibles). */
  opciones: ReadonlyMap<string, OpcionAnualDto>;
}

/**
 * T-2b: la vista previa del Pagar a partir de la vista previa de la caja del borrador (`v`): sus renglones con la situación y la fecha
 * límite, y sus totales tal cual. `venceElPeriodo`: el último día que cubre lo ya pagado (fecha de lo «por vencer»).
 * Spec 025, T-2: los renglones `anual` también salen (H5: antes se descartaban); cada renglón dice en qué pago va (`pago`, de
 * `seleccion.grupos`) y el último renglón de cada TAG elegible lleva su `opcionAnual`.
 */
export function aPagarDeVista(
  variante: VarianteAPagar, periodo: Mes, v: VistaPreviaDto, venceElPeriodo: Fecha, estadoDe: EstadoDeRenglon, seleccion: SeleccionAPagar = { grupos: [], opciones: new Map() },
): Omit<APagarDto, 'medio' | 'cargoServicioCentavos' | 'importeCentavos' | 'division'> {
  const validos = v.renglones.filter((r) => (r.tipo === 'mensual' || r.tipo === 'anual' || r.tipo === 'cuota_unidad') && r.desdeMes && r.hastaMes);
  const renglones = validos.map((r, i): RenglonAPagarDto => {
    const tipo = r.tipo as RenglonAPagarDto['tipo'];
    const tagId = tipo === 'cuota_unidad' ? null : r.tagId;
    const e = estadoDe(tagId);
    const debe = DEBE.has(e.estadoCobranza);
    const ultimoDelTag = tagId !== null && !validos.slice(i + 1).some((x) => x.tagId === tagId && x.tipo !== 'cuota_unidad');
    const pago = seleccion.grupos.findIndex((g) => g.piezas.some((p) => p.tagId === tagId && (p.parte === 'todo' || p.parte === (tipo === 'anual' ? 'anual' : 'mensual'))));
    return {
      tipo, tagId, numero: r.numero, unidad: r.unidadClave ?? null, desdeMes: r.desdeMes as string, hastaMes: r.hastaMes as string, meses: r.mesesCobrados ?? 0,
      precioUnitarioCentavos: r.precioUnitarioCentavos, importeCentavos: r.importeCentavos, situacion: debe ? 'debe' : 'por_vencer', estadoCobranza: e.estadoCobranza,
      fechaLimite: debe ? e.ultimoDiaPago : venceElPeriodo, tagsIncluidos: tipo === 'cuota_unidad' ? (v.casa?.tagsCubiertos.length ?? null) : null, pago: pago < 0 ? 1 : pago + 1, opcionAnual: (ultimoDelTag && seleccion.opciones.get(tagId)) || null,
    };
  });
  return { variante, periodo, renglones, subtotalCentavos: v.subtotalCentavos, ivaCentavos: v.ivaCentavos, totalCentavos: v.totalCentavos, pagoEnCurso: null };
}

// --- Spec 025, T-2: la anualidad en el portal y la división por tope ---

/** 422: la anualidad no se ofrece en línea para esa selección (privada que cobra por casa, o TAG de un titular que no es residente). */
export const ANUALIDAD_NO_DISPONIBLE = (detalles?: Record<string, unknown>) =>
  new ErrorApi(422, 'ANUALIDAD_NO_DISPONIBLE', 'La anualidad no está disponible en línea para ese TAG. Puedes pagarla en la caja.', detalles ? { detalles } : {});

/** S18: el pago (o una parte que no se puede dividir) pasa el tope del pago en línea. */
export const TOPE_EXCEDIDO = () => new ErrorApi(422, 'TOPE_EXCEDIDO', 'Este monto no se puede pagar en línea. Por favor paga en la caja.');

/**
 * Los TAGs del Pagar a los que se les ofrece la anualidad (Q3-A, reglas del Chief del 2026-12-21): los que llevan su mensualidad en el
 * borrador del Pagar (deban o no) y tienen anualidad en la propuesta (`proponerAnualidad`: solo TAGs de residente). Ninguno en una privada
 * que cobra por casa (`porUnidad`), donde la cuota de la casa sigue mensual.
 */
export function elegiblesAnualidad(borrador: Pick<BorradorCon<Metodo>, 'renglones'>, propuesta: PropuestaDto, porUnidad: boolean): string[] {
  if (porUnidad) return [];
  return borrador.renglones
    .filter((r) => r.esquema === 'mensual' && r.tagId && propuesta.renglones.find((x) => x.tagId === r.tagId)?.anualidad)
    .map((r) => r.tagId as string);
}

/**
 * Spec 025, T-2 (§1.1 del delta): el borrador del Pagar con la anualidad de los TAGs de `anual`. Por cada uno cambia su mensualidad por lo
 * vencido (`propuesta.anualidad.vencidas`, si hay) más un renglón `anual`; el núcleo (`calcularTicket`) le pone el inicio (el periodo
 * siguiente a lo vencido, nunca antes del periodo en curso) y el precio (con `en_linea` siempre 12 meses, sin promo). Al calcular el pago
 * revalida la regla de siempre (ADEUDO_PENDIENTE / ESQUEMA_INVALIDO, contra `hoy`); al confirmarlo, con el `desde` ya congelado en el
 * borrador, `cobrarTag` solo exige continuidad contra lo pagado (MES_YA_PAGADO / ESQUEMA_INVALIDO), no contra `hoy`. Puro.
 * - Un id sin mensualidad en el borrador se ignora: es un TAG que ya no tiene nada que pagar en este Pagar (p. ej. el que pagó el grupo 1
 *   de una división: la web repite la misma selección para el grupo 2) o que no es del titular.
 * - Un TAG del borrador sin anualidad en la propuesta (titular que no es residente): 422 `ANUALIDAD_NO_DISPONIBLE`.
 */
export function conAnualidad<M extends Metodo>(borrador: BorradorCon<M>, propuesta: PropuestaDto, anual: readonly string[]): BorradorCon<M> {
  const elegidos = new Set(anual);
  const renglones = borrador.renglones.flatMap((r): BorradorCon<M>['renglones'] => {
    if (r.esquema !== 'mensual' || !r.tagId || !elegidos.has(r.tagId)) return [r];
    const a = propuesta.renglones.find((x) => x.tagId === r.tagId)?.anualidad;
    if (!a) throw ANUALIDAD_NO_DISPONIBLE({ tagId: r.tagId });
    return [...(a.vencidas ? [{ tagId: r.tagId, esquema: 'mensual' as const, desde: a.vencidas.desde, meses: a.vencidas.meses }] : []), { tagId: r.tagId, esquema: 'anual' as const, desde: a.desde }];
  });
  return { ...borrador, renglones };
}

/** Un TAG completo (o la cuota de la casa, `tagId` nulo) para dividir el pago: lo que paga de mensualidades y de anualidad. */
export interface BloquePago {
  tagId: string | null;
  /** Para ordenar: el número del TAG (vacío en la casa). */
  numero: string;
  /** Tiene adeudo (MOROSO, SUSPENDER o SIN_PAGO): va antes. */
  debe: boolean;
  /** Las mensualidades del bloque (con anualidad: solo las vencidas). */
  mensualCentavos: number;
  /** La anualidad (0 si eligió mensualidad). */
  anualCentavos: number;
}

/** Qué parte de un bloque va en un pago: todo el TAG, o (si el TAG solo pasa del tope) sus mensualidades vencidas o su anualidad. */
export interface PiezaPago {
  tagId: string | null;
  parte: 'todo' | 'mensual' | 'anual';
}

export interface GrupoPago {
  piezas: PiezaPago[];
  /** Las cuotas del grupo (sin el cargo por servicio). */
  totalCentavos: number;
}

/**
 * Spec 025, T-2 (Q1-A): divide la selección en pagos sucesivos que caben en el tope por pago, cada uno con su cargo por servicio
 * (`total + cargo ≤ tope`). Puro.
 * - Bloques por TAG completo: primero los que deben y luego por número (la casa antes que los TAGs). Cada uno va en el primer pago donde
 *   cabe; si no cabe en ninguno, abre el siguiente.
 * - Un TAG que solo pasa del tope se parte: sus vencidas en un pago y su anualidad en el siguiente (ya pagadas las vencidas, la anualidad
 *   va sola: `core/ticket.ts`).
 * - Si sus vencidas (o un TAG sin anualidad, o la anualidad sola) no caben en un pago: 422 `TOPE_EXCEDIDO` («paga en la caja»).
 */
export function dividirPorTope(bloques: readonly BloquePago[], topeCentavos: number, cargoCentavos: number): GrupoPago[] {
  const cabe = topeCentavos - cargoCentavos;
  const orden = [...bloques].sort((a, b) => Number(b.debe) - Number(a.debe) || Number(a.tagId !== null) - Number(b.tagId !== null) || a.numero.localeCompare(b.numero));
  const piezas: { pieza: PiezaPago; centavos: number }[] = [];
  for (const b of orden) {
    const total = b.mensualCentavos + b.anualCentavos;
    if (total <= cabe) piezas.push({ pieza: { tagId: b.tagId, parte: 'todo' }, centavos: total });
    else if (b.anualCentavos > 0 && b.mensualCentavos > 0 && b.mensualCentavos <= cabe && b.anualCentavos <= cabe) {
      piezas.push({ pieza: { tagId: b.tagId, parte: 'mensual' }, centavos: b.mensualCentavos }, { pieza: { tagId: b.tagId, parte: 'anual' }, centavos: b.anualCentavos });
    } else throw TOPE_EXCEDIDO();
  }
  // Cada pieza en el primer pago donde cabe (en orden: los que deben quedan en los primeros), para no cobrar más cargos de los necesarios.
  // La anualidad de un TAG partido va siempre en un pago posterior al de sus vencidas.
  const grupos: GrupoPago[] = [];
  for (const { pieza, centavos } of piezas) {
    const desde = pieza.parte === 'anual' ? grupos.findIndex((g) => g.piezas.some((x) => x.tagId === pieza.tagId)) + 1 : 0;
    const g = grupos.find((x, i) => i >= desde && x.totalCentavos + centavos <= cabe);
    if (g) {
      g.piezas.push(pieza);
      g.totalCentavos += centavos;
    } else grupos.push({ piezas: [pieza], totalCentavos: centavos });
  }
  return grupos;
}

/**
 * Los bloques de la vista previa de la caja (`v`) del borrador del Pagar. Nulo si sus renglones no suman el total (IVA, ajuste o un
 * concepto que el Pagar no conoce): entonces no se divide.
 */
export function bloquesDeVista(v: VistaPreviaDto, propuesta: PropuestaDto): BloquePago[] | null {
  const bloques = new Map<string | null, BloquePago>();
  for (const r of v.renglones ?? []) {
    if (r.tipo !== 'mensual' && r.tipo !== 'anual' && r.tipo !== 'cuota_unidad') return null;
    const tagId = r.tipo === 'cuota_unidad' ? null : r.tagId;
    const estado = tagId === null ? propuesta.cuotaCasa?.estadoActual : propuesta.renglones.find((x) => x.tagId === tagId)?.estadoActual;
    const b = bloques.get(tagId) ?? { tagId, numero: r.numero ?? '', debe: DEBE.has(estado ?? ''), mensualCentavos: 0, anualCentavos: 0 };
    if (r.tipo === 'anual') b.anualCentavos += r.importeCentavos;
    else b.mensualCentavos += r.importeCentavos;
    bloques.set(tagId, b);
  }
  const lista = [...bloques.values()];
  return lista.reduce((n, b) => n + b.mensualCentavos + b.anualCentavos, 0) === v.totalCentavos ? lista : null;
}

/** El borrador de un grupo de la división: solo sus piezas (la parte de cada TAG y la cuota de la casa si va en él). */
export function borradorDelGrupo<M extends Metodo>(borrador: BorradorCon<M>, grupo: GrupoPago): BorradorCon<M> {
  const parte = (tagId: string | null) => grupo.piezas.find((p) => p.tagId === tagId)?.parte;
  const renglones = borrador.renglones.filter((r) => {
    const p = parte(r.tagId ?? null);
    return p === 'todo' || (p !== undefined && p === r.esquema);
  });
  const { cuotaCasa, ...resto } = borrador;
  const casa = parte(null) && cuotaCasa ? { cuotaCasa } : {};
  return { ...resto, renglones, ...casa };
}

/** Un grupo para el contrato (`APagarDto.division`). */
export function grupoDto(g: GrupoPago, bloques: readonly BloquePago[], cargoCentavos: number, numero: number): GrupoAPagarDto {
  const tagIds = [...new Set(g.piezas.flatMap((p) => (p.tagId === null ? [] : [p.tagId])))];
  const anual = g.piezas.filter((p) => p.tagId !== null && (p.parte === 'anual' || (p.parte === 'todo' && (bloques.find((b) => b.tagId === p.tagId)?.anualCentavos ?? 0) > 0))).map((p) => p.tagId as string);
  return { numero, tagIds, anual, cuotaCasa: g.piezas.some((p) => p.tagId === null), totalCentavos: g.totalCentavos, cargoServicioCentavos: cargoCentavos, importeCentavos: g.totalCentavos + cargoCentavos };
}
