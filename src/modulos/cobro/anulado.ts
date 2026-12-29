import type { EntityManager } from 'typeorm';
import { PLAZO_ANULACION_HORAS, PLAZO_SUSTITUCION_HORAS, type MetodoDevolucion } from '../../core/saldo-anulacion';
import type { Ticket } from '../../db/entidades';

/** Un plazo con el reloj de la base (48 horas para anular, 24 para cobrar de nuevo). `hasta` nulo: no vence (pago en línea). */
export interface Plazo {
  hasta: Date | null;
  vencido: boolean;
}

const SIN_PLAZO: Plazo = { hasta: null, vencido: false };
const INTERVALO = `interval '${PLAZO_ANULACION_HORAS} hours'`;
const INTERVALO_SUSTITUCION = `interval '${PLAZO_SUSTITUCION_HORAS} hours'`;

/**
 * Spec 043: hasta cuándo se puede pedir la anulación: 48 horas desde que se emitió el ticket, en todos los roles. No vencen un pago en línea ni el que
 * estorba anular uno con contracargo. Spec 052: al anular y cobrar de nuevo sin autorización (`tambienEnLinea`) vencen todos, también el pago en
 * línea, sin esa excepción: la diferencia sale de la caja y no de Openpay.
 */
export async function plazoParaAnular(m: EntityManager, t: Pick<Ticket, 'id' | 'metodo'>, tambienEnLinea = false): Promise<Plazo> {
  if (t.metodo === 'en_linea' && !tambienEnLinea) return SIN_PLAZO;
  const [f]: Plazo[] = await m.query(`SELECT creado_en + ${INTERVALO} AS hasta, now() > creado_en + ${INTERVALO} AS vencido FROM tickets WHERE id = $1`, [t.id]);
  return f.vencido && !tambienEnLinea && (await estorbaContracargo(m, t.id)) ? SIN_PLAZO : f;
}

/**
 * Un pago en línea con contracargo o reembolsado fuera de keyloop se quedó sin dinero y su ticket se tiene que poder anular; si un ticket de caja
 * posterior lo estorba (`ANULAR_POSTERIOR_PRIMERO`), ese no vence. Sigue las mismas relaciones que `calcularRegresos`, de uno en otro: meses del
 * mismo TAG o de la misma casa, la reposición de uno de sus TAGs y lo cobrado a un TAG que dio de alta. Una alerta de una devolución por
 * suspensión no cuenta: de ese ticket ya salió dinero y no se anula.
 */
async function estorbaContracargo(m: EntityManager, ticketId: string): Promise<boolean> {
  const servicio = "('mensual', 'anual', 'ciclo')";
  const [f]: { estorba: boolean }[] = await m.query(
    `WITH RECURSIVE cadena AS (
       SELECT t.id, t.folio FROM tickets t JOIN tickets este ON este.id = $1 AND este.privada_id = t.privada_id AND este.titular_id = t.titular_id
       WHERE t.estado = 'vigente' AND t.metodo = 'en_linea' AND t.folio < este.folio AND EXISTS (
         SELECT 1 FROM pagos_en_linea p JOIN pagos_en_linea_alertas a ON a.pago_id = p.id
         WHERE p.privada_id = t.privada_id AND p.ticket_id = t.id AND a.tipo IN ('CONTRACARGO', 'REEMBOLSADO_FUERA') AND a.variante NOT LIKE 'devolucion:%')
       UNION
       SELECT t2.id, t2.folio FROM cadena c
       JOIN tickets este ON este.id = $1
       JOIN tickets t2 ON t2.privada_id = este.privada_id AND t2.titular_id = este.titular_id AND t2.estado = 'vigente' AND t2.folio > c.folio AND t2.folio <= este.folio
       JOIN ticket_renglones r2 ON r2.privada_id = t2.privada_id AND r2.ticket_id = t2.id
       LEFT JOIN tags g ON g.id = r2.tag_id
       WHERE (r2.tipo IN ${servicio} AND g.creado_por_ticket_id = c.id)
          OR (r2.tipo = 'reposicion' AND EXISTS (SELECT 1 FROM tags x WHERE x.id = g.repone_a_tag_id AND x.creado_por_ticket_id = c.id))
          OR EXISTS (SELECT 1 FROM ticket_renglones r1 WHERE r1.privada_id = t2.privada_id AND r1.ticket_id = c.id AND (
               (r1.tipo IN ${servicio} AND r2.tipo IN ${servicio} AND r2.tag_id = r1.tag_id AND r2.hasta_mes >= r1.desde_mes)
            OR (r1.tipo = 'cuota_unidad' AND r2.tipo = 'cuota_unidad' AND r2.unidad_id = r1.unidad_id AND r2.hasta_mes >= r1.desde_mes)
            OR (r1.tipo IN ${servicio} AND r2.tipo = 'reposicion' AND g.repone_a_tag_id = r1.tag_id)))
     )
     SELECT EXISTS (SELECT 1 FROM cadena WHERE id = $1) AS estorba`,
    [ticketId],
  );
  return f.estorba;
}

/**
 * Spec 043: hasta cuándo se puede cobrar el ticket que sustituye a un anulado, desde que se autorizó la anulación; spec 052: 24 horas
 * (`PLAZO_SUSTITUCION_HORAS`, antes 48). Un pago en línea no vence.
 */
export async function plazoParaSustituir(m: EntityManager, t: Pick<Ticket, 'id' | 'metodo'>): Promise<Plazo> {
  if (t.metodo === 'en_linea') return SIN_PLAZO;
  const [f]: Plazo[] = await m.query(`SELECT anulado_en + ${INTERVALO_SUSTITUCION} AS hasta, now() > anulado_en + ${INTERVALO_SUSTITUCION} AS vencido FROM tickets WHERE id = $1`, [t.id]);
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
 * (Openpay lo devuelve completo), salvo el anulado sin autorización (spec 052), que conserva su cobro.
 */
export function saldoDe(t: Pick<Ticket, 'conservaCobro' | 'totalCentavos'>, devoluciones: readonly DevolucionHecha[]): number {
  if (!t.conservaCobro) return 0;
  return t.totalCentavos - devoluciones.filter((d) => d.tipo === 'anulacion').reduce((s, d) => s + d.montoCentavos, 0);
}
