import type { EntityManager } from 'typeorm';
import type { TagReutilizableDto } from './cobro.dto';

/**
 * Spec 041 (I1): los TAGs cuyo número se puede usar otra vez al cobrar en lugar del ticket anulado `ticketId`: los que dio de alta ese ticket,
 * o uno anterior de su cadena de sustituciones (120 ← 121 ← 122), y canceló su anulación. Del mismo titular y todavía la asignación actual.
 *
 * Quién lo canceló sale de su último `cancelar` en la bitácora: la anulación deja ahí el `ticketId` y ningún otro camino lo escribe (un
 * supervisor puede poner «anulación» de motivo a mano). `motivo_estado` descarta al que después cambió la importación, que no deja bitácora por TAG.
 */
export async function tagsReutilizables(m: EntityManager, privadaId: string, ticketId: string, titularId: string): Promise<TagReutilizableDto[]> {
  const filas: { id: string; numero: string; vehiculo_id: string | null; es_reposicion: boolean; repone_id: string | null; repone_numero: string | null }[] = await m.query(
    `WITH RECURSIVE cadena AS (
       SELECT id, sustituye_ticket_id FROM tickets WHERE privada_id = $1 AND id = $2 AND estado = 'anulado'
       UNION ALL
       SELECT t.id, t.sustituye_ticket_id FROM tickets t JOIN cadena c ON t.privada_id = $1 AND t.id = c.sustituye_ticket_id
     )
     SELECT g.id, g.numero, g.vehiculo_id, (c.antes ? 'reponeA') AS es_reposicion, a.id AS repone_id, a.numero AS repone_numero
     FROM cadena k
     JOIN tags g ON g.privada_id = $1 AND g.creado_por_ticket_id = k.id
     JOIN LATERAL (
       SELECT b.antes, b.despues FROM bitacora b
       WHERE b.privada_id = $1 AND b.entidad = 'tag' AND b.entidad_id = g.id::text AND b.accion = 'cancelar' ORDER BY b.id DESC LIMIT 1
     ) c ON c.despues->>'ticketId' = k.id::text
     LEFT JOIN tags a ON a.privada_id = $1 AND a.numero = c.antes->>'reponeA' AND a.titular_id = g.titular_id AND a.asignacion_actual AND a.estado_admin = 'activo'
     WHERE g.titular_id = $3 AND g.asignacion_actual AND g.estado_admin = 'cancelado' AND g.motivo_estado = 'anulación'
     ORDER BY g.numero`,
    [privadaId, ticketId, titularId],
  );
  return filas.map((f) => ({ tagId: f.id, numero: f.numero, origen: f.es_reposicion ? ('reposicion' as const) : ('nuevo' as const), vehiculoId: f.vehiculo_id, repone: f.repone_id ? { tagId: f.repone_id, numero: f.repone_numero as string } : null }));
}
