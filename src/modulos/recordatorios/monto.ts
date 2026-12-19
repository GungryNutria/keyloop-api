import { periodoQueVence, venceEl } from '../../core/fechas-cobranza';
import { compararMeses, sumarDias, sumarMeses, type Fecha, type Mes } from '../../core/meses';
import type { BorradorDto, MetodoDto, PropuestaDto } from '../cobro/cobro.dto';
import { borradorDeAdeudo } from '../residente/adeudo';
import type { TipoAviso } from './enviador-aviso';

/**
 * El monto de un aviso y el monto a pagar en línea salen de aquí: el borrador que la caja cobraría, para pasarlo por
 * `CobroService.vistaPrevia`. Así el aviso 1, la propuesta de la caja y (020 F2) el Pagar del portal dicen la misma cantidad.
 */

const alCorriente = (estado: string) => estado === 'OK' || estado === 'AVISAR';

/** Lo que identifica un aviso de la 021: tipo, periodo y (aviso de casa) la casa. */
export interface AvisoMonto {
  tipo: TipoAviso;
  periodo: Mes;
  unidadId: string | null;
}

/**
 * Los renglones por TAG que la caja cobraría para el periodo que vence, en el orden de la propuesta: lo que deben (como
 * `GET /residente/adeudo`) y una mensualidad de cada TAG al corriente que vence en `periodo`. Decisión del Chief (2026-12-19): el TAG por
 * vencer va junto al moroso, igual que en la propuesta de la caja (`core/propuesta.ts#proponerCobro`).
 */
function renglonesDelPeriodo(propuesta: PropuestaDto, periodo: Mes, metodo: MetodoDto): BorradorDto['renglones'] {
  const debe = new Map((borradorDeAdeudo(propuesta, metodo)?.renglones ?? []).map((r) => [r.tagId, r]));
  return propuesta.renglones.flatMap((r) => {
    const adeudo = debe.get(r.tagId);
    if (adeudo) return [adeudo];
    return r.esquema === 'mensual' && alCorriente(r.estadoActual) && r.desdeMes === periodo ? [{ tagId: r.tagId, esquema: 'mensual' as const, desde: periodo, meses: 1 }] : [];
  });
}

/**
 * El borrador del aviso (spec 021, era `RecordatoriosJob.total()`).
 * - Aviso de casa (T-3b): solo la cuota de la casa, una vez. Aviso 1: la mensualidad del periodo que vence; aviso 2: los meses que debe.
 * - Aviso por TAG: aviso 1, una mensualidad de cada TAG que vence ese periodo MÁS lo que deben sus otros TAGs (decisión del
 *   Chief: el mismo total que la caja y que el Pagar del portal); aviso 2, todo lo que deben sus TAGs (como `GET /residente/adeudo`). Los
 *   dos sin la cuota de una casa, que tiene su propio aviso.
 * Nulo si no hay nada que cobrar (en el aviso 1, si ningún TAG vence en el periodo).
 */
export function borradorDelAviso(propuesta: PropuestaDto, a: AvisoMonto, metodo: MetodoDto): BorradorDto | null {
  const vence = (estado: string, desde: string | null) => alCorriente(estado) && desde === a.periodo;
  if (a.unidadId) {
    const cuota = propuesta.cuotaCasa?.unidadId === a.unidadId ? propuesta.cuotaCasa : undefined;
    const casa = !cuota ? undefined
      : a.tipo === 'vence' ? (vence(cuota.estadoActual, cuota.desdeMes) ? { desde: a.periodo, meses: 1 } : undefined)
      : cuota.estadoActual === 'MOROSO' ? { desde: cuota.desdeMes, meses: cuota.meses } : undefined;
    return casa ? { titularId: propuesta.titularId, renglones: [], cuotaCasa: casa, metodo } : null;
  }
  if (a.tipo === 'plazo') {
    const adeudo = borradorDeAdeudo(propuesta, metodo);
    return adeudo && adeudo.renglones.length > 0 ? { titularId: adeudo.titularId, renglones: adeudo.renglones, metodo } : null;
  }
  if (!propuesta.renglones.some((r) => r.esquema === 'mensual' && vence(r.estadoActual, r.desdeMes))) return null;
  return { titularId: propuesta.titularId, renglones: renglonesDelPeriodo(propuesta, a.periodo, metodo), metodo };
}

/** El borrador de un aviso y, en el aviso 1 por TAG con adeudo, sus partes para la plantilla `vence_con_adeudo`. */
export interface MontoDelAviso {
  borrador: BorradorDto;
  /** Aviso 1 por TAG: lo pendiente de sus otros TAGs (MOROSO, SUSPENDER o SIN_PAGO); nulo si el total es solo lo que vence. */
  pendiente: BorradorDto | null;
  /** Aviso 1 por TAG: los números de los TAGs que vencen en el periodo, en el orden de la propuesta. */
  numerosQueVencen: string[];
}

/**
 * El borrador del aviso (`borradorDelAviso`) más lo que el job necesita para elegir la plantilla (decisión del Chief, 2026-12-19).
 * En el titular mixto (TAG A MOROSO o SUSPENDER y TAG B que vence) conviven dos avisos, cada uno con fechas veraces:
 * - aviso 1 (`vence_con_adeudo`): B vence el `venceEl` de B, "además tienes <A> pendiente" y el total A + B; sin "puedes pagar hasta",
 *   porque el último día de B no es el de A;
 * - aviso 2 (`plazo`, solo con `avisoPlazoActivo`, y solo si A está en MOROSO y en su ventana): A, con las fechas de A, como siempre.
 *   Si A ya está en SUSPENDER no hay aviso 2; "pendiente" sigue siendo cierto en el aviso 1 (también si A nunca pagó, SIN_PAGO).
 * Las llaves de idempotencia son distintas (tipo `vence` y `plazo`), así que el mismo día pueden salir los dos.
 */
export function montoDelAviso(propuesta: PropuestaDto, a: AvisoMonto, metodo: MetodoDto): MontoDelAviso | null {
  const borrador = borradorDelAviso(propuesta, a, metodo);
  if (!borrador) return null;
  if (a.unidadId || a.tipo !== 'vence') return { borrador, pendiente: null, numerosQueVencen: [] };
  const adeudo = borradorDeAdeudo(propuesta, metodo)?.renglones ?? [];
  const deben = new Set(adeudo.map((r) => r.tagId));
  const vencen = new Set(borrador.renglones.filter((r) => !deben.has(r.tagId)).map((r) => r.tagId));
  return {
    borrador,
    pendiente: adeudo.length > 0 ? { titularId: propuesta.titularId, renglones: adeudo, metodo } : null,
    numerosQueVencen: propuesta.renglones.filter((r) => vencen.has(r.tagId)).map((r) => r.numero),
  };
}

/** El periodo que vence (el del aviso 1): `core/fechas-cobranza.ts#periodoQueVence`, el mismo que usa la propuesta de la caja. */
export { periodoQueVence };

/**
 * Para el Pagar del portal (020 F2; decisión del Chief N-b): hoy está dentro de los días de aviso del periodo que vence, la misma ventana
 * del aviso 1 (`seleccion.ts#avisosDe`): de `venceEl` − `avisoVenceDias` a `venceEl`, inclusive. Fuera de ella no dice «Por vencer» sino
 * «Estás al corriente» con [Adelantar]. `periodoQueVence` garantiza que hoy nunca pasa de `venceEl`.
 */
export function enAvisoDeVence(hoy: Fecha, diaInicio: number, avisoVenceDias: number): boolean {
  return hoy >= sumarDias(venceEl(sumarMeses(periodoQueVence(hoy, diaInicio), -1), diaInicio), -avisoVenceDias);
}

/** Cómo se ve lo que el titular puede pagar en línea (020 F2, Pagar del portal). */
export type VarianteAPagar = 'debe' | 'por_vencer' | 'al_corriente';

export interface APagar {
  variante: VarianteAPagar;
  /** El borrador para `vistaPrevia`; nulo si está al corriente y no hay nada que ofrecer (ya pagó el periodo que vence). */
  borrador: BorradorDto | null;
  /** Al corriente sin monto: el primer periodo que le falta pagar ("Tu siguiente pago es <mes>"). */
  siguiente: Mes | null;
}

/**
 * Lo que el titular paga en línea (020 F2: el Pagar del portal, «lo mismo que el aviso»; la F2 T-2 lo mueve a `modulos/pagos`), anclado a `periodo` (`periodoQueVence` de hoy):
 * - lo por vencer es EXACTAMENTE el aviso 1 de ese periodo (`borradorDelAviso` de tipo `vence`, el de sus TAGs más el de su casa): el
 *   mismo total que el aviso;
 * - `debe`: el adeudo (como `GET /residente/adeudo`, TAGs y casa) más lo por vencer;
 * - `por_vencer`: sin adeudo, lo por vencer (algo en AVISAR de `periodo`) y `enAviso` (hoy en los días de aviso, `enAvisoDeVence`);
 * - `al_corriente`: lo demás. Con lo del periodo que vence (antes de los días de aviso, o en OK) se ofrece esa mensualidad (Adelantar); si
 *   ya está pagado más allá, ningún monto (`siguiente` dice desde cuándo le toca).
 * Sin parciales ni anualidad. Nulo si no hay nada que cobrar ni que mostrar.
 */
export function borradorAPagar(propuesta: PropuestaDto, periodo: Mes, metodo: MetodoDto, enAviso: boolean): APagar | null {
  const adeudo = borradorDeAdeudo(propuesta, metodo);
  const renglones = renglonesDelPeriodo(propuesta, periodo, metodo);
  const c = propuesta.cuotaCasa;
  const casa = c ? borradorDelAviso(propuesta, { tipo: 'vence', periodo, unidadId: c.unidadId }, metodo) : null;
  const cuotaCasa = adeudo?.cuotaCasa ?? casa?.cuotaCasa;
  const borrador: BorradorDto | null = renglones.length > 0 || cuotaCasa ? { titularId: propuesta.titularId, renglones, ...(cuotaCasa ? { cuotaCasa } : {}), metodo } : null;
  if (adeudo) return { variante: 'debe', borrador, siguiente: null };
  if (borrador) {
    const avisar = propuesta.renglones.some((r) => r.estadoActual === 'AVISAR' && r.desdeMes === periodo) || (casa !== null && c?.estadoActual === 'AVISAR');
    return { variante: avisar && enAviso ? 'por_vencer' : 'al_corriente', borrador, siguiente: null };
  }
  const pendientes = [
    ...propuesta.renglones.filter((r) => r.esquema === 'mensual' && alCorriente(r.estadoActual) && r.desdeMes !== null).map((r) => r.desdeMes as string),
    ...(c && alCorriente(c.estadoActual) ? [c.desdeMes] : []),
  ].sort(compararMeses);
  return pendientes.length > 0 ? { variante: 'al_corriente', borrador: null, siguiente: pendientes[0] } : null;
}
