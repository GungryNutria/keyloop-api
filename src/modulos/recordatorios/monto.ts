import { desfaseVencimiento } from '../../core/estado-cobranza';
import { compararMeses, normalizarMes, siguienteMes, sumarDias, type Fecha, type Mes } from '../../core/meses';
import type { BorradorDto, MetodoDto, PropuestaDto } from '../cobro/cobro.dto';
import { borradorDeAdeudo } from '../residente/adeudo';
import type { TipoAviso } from './enviador-aviso';

/**
 * El monto de un aviso y el monto a pagar por WhatsApp salen de aquí (spec 022, H1): el borrador que la caja cobraría, para pasarlo por
 * `CobroService.vistaPrevia`. Así el aviso, "ver lo que debo" del bot y (T-3a) el pago por transferencia dicen la misma cantidad.
 */

const alCorriente = (estado: string) => estado === 'OK' || estado === 'AVISAR';

/** Lo que identifica un aviso de la 021: tipo, periodo y (aviso de casa) la casa. */
export interface AvisoMonto {
  tipo: TipoAviso;
  periodo: Mes;
  unidadId: string | null;
}

/**
 * El borrador del aviso (spec 021, era `RecordatoriosJob.total()`).
 * - Aviso de casa (T-3b): solo la cuota de la casa, una vez. Aviso 1: la mensualidad del periodo que vence; aviso 2: los meses que debe.
 * - Aviso por TAG: aviso 1, una mensualidad de cada TAG que vence ese periodo; aviso 2, todo lo que deben sus TAGs (como
 *   `GET /residente/adeudo`, sin la cuota de una casa, que tiene su propio aviso).
 * Nulo si no hay nada que cobrar.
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
  const renglones = propuesta.renglones
    .filter((r) => r.esquema === 'mensual' && vence(r.estadoActual, r.desdeMes))
    .map((r) => ({ tagId: r.tagId, esquema: 'mensual' as const, desde: a.periodo, meses: 1 }));
  return renglones.length > 0 ? { titularId: propuesta.titularId, renglones, metodo } : null;
}

/**
 * El periodo que vence (el del aviso 1): el siguiente al que hay que tener pagado hoy para estar al corriente. Es la misma cuenta de
 * `estadoCobranza` (hoy − D) y de `seleccion.ts#avisosDe` (`siguienteMes(pagadoHasta)` de quien está al corriente sin adelantar).
 */
export function periodoQueVence(hoy: Fecha, diaInicio: number): Mes {
  return siguienteMes(normalizarMes(sumarDias(hoy, -desfaseVencimiento(diaInicio))));
}

/** Cómo se ve "Ver lo que debo" (spec 022, guion b03). */
export type VarianteAPagar = 'debe' | 'por_vencer' | 'al_corriente';

export interface APagar {
  variante: VarianteAPagar;
  /** El borrador para `vistaPrevia`; nulo si está al corriente y no hay nada que ofrecer (ya pagó el periodo que vence). */
  borrador: BorradorDto | null;
  /** Al corriente sin monto: el primer periodo que le falta pagar ("Tu siguiente pago es <mes>"). */
  siguiente: Mes | null;
}

/**
 * Lo que el titular paga por WhatsApp (spec 022, Q3), anclado a `periodo` (`periodoQueVence` de hoy):
 * - lo por vencer es EXACTAMENTE el aviso 1 de ese periodo (`borradorDelAviso` de tipo `vence`, el de sus TAGs más el de su casa): el
 *   mismo total que el aviso;
 * - `debe`: el adeudo (como `GET /residente/adeudo`, TAGs y casa) más lo por vencer;
 * - `por_vencer`: sin adeudo, lo por vencer (si algo está en AVISAR);
 * - `al_corriente`: todo lo que queda ya está pagado más allá; se ofrece la mensualidad solo si empieza en `periodo` y si no, ningún monto
 *   (`siguiente` dice desde cuándo le toca).
 * Sin parciales ni anualidad. Nulo si no hay nada que cobrar ni que mostrar.
 */
export function borradorAPagar(propuesta: PropuestaDto, periodo: Mes, metodo: MetodoDto): APagar | null {
  const adeudo = borradorDeAdeudo(propuesta, metodo);
  const tags = borradorDelAviso(propuesta, { tipo: 'vence', periodo, unidadId: null }, metodo);
  const c = propuesta.cuotaCasa;
  const casa = c ? borradorDelAviso(propuesta, { tipo: 'vence', periodo, unidadId: c.unidadId }, metodo) : null;
  const renglones = [...(adeudo?.renglones ?? []), ...(tags?.renglones ?? [])];
  const cuotaCasa = adeudo?.cuotaCasa ?? casa?.cuotaCasa;
  const borrador: BorradorDto | null = renglones.length > 0 || cuotaCasa ? { titularId: propuesta.titularId, renglones, ...(cuotaCasa ? { cuotaCasa } : {}), metodo } : null;
  if (adeudo) return { variante: 'debe', borrador, siguiente: null };
  if (borrador) {
    const avisar = propuesta.renglones.some((r) => r.estadoActual === 'AVISAR' && r.desdeMes === periodo) || (casa !== null && c?.estadoActual === 'AVISAR');
    return { variante: avisar ? 'por_vencer' : 'al_corriente', borrador, siguiente: null };
  }
  const pendientes = [
    ...propuesta.renglones.filter((r) => r.esquema === 'mensual' && alCorriente(r.estadoActual) && r.desdeMes !== null).map((r) => r.desdeMes as string),
    ...(c && alCorriente(c.estadoActual) ? [c.desdeMes] : []),
  ].sort(compararMeses);
  return pendientes.length > 0 ? { variante: 'al_corriente', borrador: null, siguiente: pendientes[0] } : null;
}
