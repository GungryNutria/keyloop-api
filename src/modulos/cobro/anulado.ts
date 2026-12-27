import type { EntityManager } from 'typeorm';
import { PLAZO_ANULACION_HORAS, type MetodoDevolucion } from '../../core/saldo-anulacion';
import type { Ticket } from '../../db/entidades';

/** Un plazo de 48 horas con el reloj de la base. `hasta` nulo: no vence (pago en línea). */
export interface Plazo {
  hasta: Date | null;
  vencido: boolean;
}

const SIN_PLAZO: Plazo = { hasta: null, vencido: false };
const INTERVALO = `interval '${PLAZO_ANULACION_HORAS} hours'`;

/** Spec 043: hasta cuándo se puede pedir la anulación: 48 horas desde que se emitió el ticket, en todos los roles. Un pago en línea no vence. */
export async function plazoParaAnular(m: EntityManager, t: Pick<Ticket, 'id' | 'metodo'>): Promise<Plazo> {
  if (t.metodo === 'en_linea') return SIN_PLAZO;
  const [f]: Plazo[] = await m.query(`SELECT creado_en + ${INTERVALO} AS hasta, now() > creado_en + ${INTERVALO} AS vencido FROM tickets WHERE id = $1`, [t.id]);
  return f;
}

/** Spec 043: hasta cuándo se puede cobrar el ticket que sustituye a un anulado: 48 horas desde que se autorizó la anulación. Un pago en línea no vence. */
export async function plazoParaSustituir(m: EntityManager, t: Pick<Ticket, 'id' | 'metodo'>): Promise<Plazo> {
  if (t.metodo === 'en_linea') return SIN_PLAZO;
  const [f]: Plazo[] = await m.query(`SELECT anulado_en + ${INTERVALO} AS hasta, now() > anulado_en + ${INTERVALO} AS vencido FROM tickets WHERE id = $1`, [t.id]);
  return f;
}

export interface DevolucionHecha {
  tipo: 'anulacion' | 'sobrante';
  montoCentavos: number;
  metodo: MetodoDevolucion;
  en: Date;
  ticketNuevoId: string | null;
}

/** El dinero que salió por un ticket anulado: al autorizar la anulación y, si el que lo sustituye costó menos, el sobrante. */
export async function devolucionesDe(m: EntityManager, ticketId: string): Promise<DevolucionHecha[]> {
  const filas: { tipo: DevolucionHecha['tipo']; monto: string; metodo: MetodoDevolucion; en: Date; nuevo: string | null }[] = await m.query(
    'SELECT tipo, monto_centavos::text AS monto, metodo, creado_en AS en, ticket_nuevo_id AS nuevo FROM devoluciones_ticket WHERE ticket_id = $1 ORDER BY creado_en',
    [ticketId],
  );
  return filas.map((f) => ({ tipo: f.tipo, montoCentavos: Number(f.monto), metodo: f.metodo, en: f.en, ticketNuevoId: f.nuevo }));
}

/**
 * Lo que quedó sin devolver al anular el ticket: el saldo que usa el que lo sustituye. 0 en un anulado de antes de la 043 y en un pago en línea
 * (Openpay lo devuelve completo).
 */
export function saldoDe(t: Pick<Ticket, 'conservaCobro' | 'totalCentavos'>, devoluciones: readonly DevolucionHecha[]): number {
  if (!t.conservaCobro) return 0;
  return t.totalCentavos - devoluciones.filter((d) => d.tipo === 'anulacion').reduce((s, d) => s + d.montoCentavos, 0);
}
