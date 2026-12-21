import { periodoQueVence, venceEl } from '../../core/fechas-cobranza';
import { compararMeses, sumarDias, sumarMeses, type Fecha, type Mes } from '../../core/meses';
import type { Metodo } from '../../core/tipos';
import type { BorradorCon, PropuestaDto, VistaPreviaDto } from '../cobro/cobro.dto';
import { borradorDeAdeudo } from '../residente/adeudo';
import type { APagarDto, RenglonAPagarDto } from './pagos-en-linea.dto';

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

/**
 * T-2b: la vista previa del Pagar a partir de la vista previa de la caja del borrador que congelaría el POST (`v`): sus renglones con la
 * situación y la fecha límite, y sus totales tal cual. `venceElPeriodo`: el último día que cubre lo ya pagado (fecha de lo «por vencer»).
 */
export function aPagarDeVista(variante: VarianteAPagar, periodo: Mes, v: VistaPreviaDto, venceElPeriodo: Fecha, estadoDe: EstadoDeRenglon): Omit<APagarDto, 'medio' | 'cargoServicioCentavos' | 'importeCentavos'> {
  const renglones = v.renglones.flatMap((r): RenglonAPagarDto[] => {
    if ((r.tipo !== 'mensual' && r.tipo !== 'cuota_unidad') || !r.desdeMes || !r.hastaMes) return [];
    const e = estadoDe(r.tipo === 'mensual' ? r.tagId : null);
    const debe = DEBE.has(e.estadoCobranza);
    return [{
      tipo: r.tipo, tagId: r.tagId, numero: r.numero, unidad: r.unidadClave ?? null, desdeMes: r.desdeMes, hastaMes: r.hastaMes, meses: r.mesesCobrados ?? 0,
      precioUnitarioCentavos: r.precioUnitarioCentavos, importeCentavos: r.importeCentavos, situacion: debe ? 'debe' : 'por_vencer', estadoCobranza: e.estadoCobranza,
      fechaLimite: debe ? e.ultimoDiaPago : venceElPeriodo,
    }];
  });
  return { variante, periodo, renglones, subtotalCentavos: v.subtotalCentavos, ivaCentavos: v.ivaCentavos, totalCentavos: v.totalCentavos, pagoEnCurso: null };
}
