import type { EntityManager } from 'typeorm';

export interface AnulacionPendiente {
  solicitudId: string;
  ticketId: string;
  folio: number;
  /** Uno de los dos. */
  tagId: string | null;
  unidadId: string | null;
}

/**
 * Spec 043: de esos TAGs y esa casa, los que toca un ticket con una anulación por autorizar (los que cobra o dio de alta). No se cobran ni se
 * reponen hasta que se resuelva: con un cobro encima, la aprobación quedaría atorada con `ANULAR_POSTERIOR_PRIMERO`. Se deriva de la
 * solicitud pendiente, así que rechazarla lo deja todo como estaba.
 */
export async function anulacionesPendientes(m: EntityManager, privadaId: string, tagIds: readonly string[], unidadId: string | null): Promise<AnulacionPendiente[]> {
  if (tagIds.length === 0 && !unidadId) return [];
  const filas: { solicitud_id: string; ticket_id: string; folio: string; tag_id: string | null; unidad_id: string | null }[] = await m.query(
    `SELECT DISTINCT s.id AS solicitud_id, t.id AS ticket_id, t.folio, x.tag_id, x.unidad_id
     FROM solicitudes s JOIN tickets t ON t.privada_id = $1 AND t.id = s.ticket_id
     CROSS JOIN LATERAL (
       SELECT r.tag_id, NULL::uuid AS unidad_id FROM ticket_renglones r WHERE r.privada_id = $1 AND r.ticket_id = t.id AND r.tag_id = ANY ($2::uuid[])
       UNION SELECT g.id, NULL FROM tags g WHERE g.privada_id = $1 AND g.creado_por_ticket_id = t.id AND g.id = ANY ($2::uuid[])
       UNION SELECT NULL, r.unidad_id FROM ticket_renglones r WHERE r.privada_id = $1 AND r.ticket_id = t.id AND r.tipo = 'cuota_unidad' AND r.unidad_id = $3
     ) x
     WHERE s.privada_id = $1 AND s.tipo = 'anulacion' AND s.estado = 'pendiente'
     ORDER BY t.folio`,
    [privadaId, tagIds, unidadId],
  );
  return filas.map((f) => ({ solicitudId: f.solicitud_id, ticketId: f.ticket_id, folio: Number(f.folio), tagId: f.tag_id, unidadId: f.unidad_id }));
}
