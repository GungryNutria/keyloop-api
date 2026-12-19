import type { Mes } from '../../core/meses';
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
 * Lo que el titular paga por WhatsApp (spec 022, Q3): si debe, TODO el adeudo (sus TAGs y su casa, como `GET /residente/adeudo`); si no
 * debe, la mensualidad que vence de cada TAG y de su casa. Sin parciales ni anualidad. `debe` dice cuál de los dos es. Nulo si no hay nada.
 */
export function borradorAPagar(propuesta: PropuestaDto, metodo: MetodoDto): { debe: boolean; borrador: BorradorDto } | null {
  const adeudo = borradorDeAdeudo(propuesta, metodo);
  if (adeudo) return { debe: true, borrador: adeudo };
  const renglones = propuesta.renglones
    .filter((r) => r.esquema === 'mensual' && r.desdeMes !== null && alCorriente(r.estadoActual))
    .map((r) => ({ tagId: r.tagId, esquema: 'mensual' as const, desde: r.desdeMes as string, meses: 1 }));
  const c = propuesta.cuotaCasa;
  const casa = c && alCorriente(c.estadoActual) ? { desde: c.desdeMes, meses: 1 } : undefined;
  if (renglones.length === 0 && !casa) return null;
  return { debe: false, borrador: { titularId: propuesta.titularId, renglones, ...(casa ? { cuotaCasa: casa } : {}), metodo } };
}
