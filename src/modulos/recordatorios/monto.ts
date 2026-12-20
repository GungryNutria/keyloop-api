import { periodoQueVence } from '../../core/fechas-cobranza';
import type { Mes } from '../../core/meses';
import type { BorradorDto, MetodoDto, PropuestaDto } from '../cobro/cobro.dto';
import { alCorriente, cuotaQueVence, renglonesDelPeriodo } from '../pagos/a-pagar';
import { borradorDeAdeudo } from '../residente/adeudo';
import type { TipoAviso } from './enviador-aviso';

/**
 * El monto de un aviso: el borrador que la caja cobraría, para pasarlo por `CobroService.vistaPrevia`. Lo que vence sale de las mismas
 * piezas que el Pagar del portal (`pagos/a-pagar.ts`, spec 020 F2), así que el aviso 1, la propuesta de la caja y el Pagar dicen la misma
 * cantidad.
 */

/** Lo que identifica un aviso de la 021: tipo, periodo y (aviso de casa) la casa. */
export interface AvisoMonto {
  tipo: TipoAviso;
  periodo: Mes;
  unidadId: string | null;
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
      : a.tipo === 'vence' ? cuotaQueVence(propuesta, a.periodo)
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
