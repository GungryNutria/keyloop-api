import type { EntityManager } from 'typeorm';
import type { TagReutilizableDto } from './cobro.dto';

/** El motivo con que la anulación deja en la bitácora cada TAG que cancela o cambia; por él se reconoce qué canceló la anulación. */
const ANULACION = 'Se anuló el ticket ';
export const motivoAnulacionTag = (folio: number | null): string => `${ANULACION}${folio}`;

/**
 * Spec 041 (I1): los TAGs cuyo número se puede usar otra vez al cobrar en lugar del ticket anulado `ticketId`: los que dio de alta ese ticket,
 * o uno anterior de su cadena de sustituciones (120 ← 121 ← 122), y canceló su anulación. Del mismo titular y todavía la asignación actual.
 *
 * Quién lo canceló sale de su último `cancelar` en la bitácora, no solo de `motivo_estado = 'anulación'`: un supervisor puede escribir ese
 * motivo a mano. Las dos cosas juntas no: a mano, el motivo del estado y el de la bitácora son el mismo texto.
 */
export async function tagsReutilizables(m: EntityManager, privadaId: string, ticketId: string, titularId: string): Promise<TagReutilizableDto[]> {
  const filas: { id: string; numero: string; vehiculo_id: string | null; repone_id: string | null; repone_numero: string | null }[] = await m.query(
    `WITH RECURSIVE cadena AS (
       SELECT id, folio, sustituye_ticket_id FROM tickets WHERE privada_id = $1 AND id = $2 AND estado = 'anulado'
       UNION ALL
       SELECT t.id, t.folio, t.sustituye_ticket_id FROM tickets t JOIN cadena c ON t.privada_id = $1 AND t.id = c.sustituye_ticket_id
     )
     SELECT g.id, g.numero, g.vehiculo_id, a.id AS repone_id, a.numero AS repone_numero
     FROM cadena k
     JOIN tags g ON g.privada_id = $1 AND g.creado_por_ticket_id = k.id
     JOIN LATERAL (
       SELECT b.motivo, b.antes FROM bitacora b
       WHERE b.privada_id = $1 AND b.entidad = 'tag' AND b.entidad_id = g.id::text AND b.accion = 'cancelar' ORDER BY b.id DESC LIMIT 1
     ) c ON c.motivo = $4::text || k.folio
     LEFT JOIN tags a ON a.privada_id = $1 AND a.numero = c.antes->>'reponeA' AND a.titular_id = g.titular_id AND a.asignacion_actual
     WHERE g.titular_id = $3 AND g.asignacion_actual AND g.estado_admin = 'cancelado' AND g.motivo_estado = 'anulación'
     ORDER BY g.numero`,
    [privadaId, ticketId, titularId, ANULACION],
  );
  return filas.map((f) => ({ tagId: f.id, numero: f.numero, vehiculoId: f.vehiculo_id, repone: f.repone_id ? { tagId: f.repone_id, numero: f.repone_numero as string } : null }));
}
