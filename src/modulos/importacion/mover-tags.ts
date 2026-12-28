import type { EntityManager } from 'typeorm';
import { noReactivable, type NoReactivable } from '../../core/reactivar';

/** Spec 047: importar puede pasar un TAG de una persona a otra. Aquí, lo que hay que saber antes de moverlo; quien escribe es `soltarParaMover`. */

export interface SinVuelta {
  porque: NoReactivable;
  /** El TAG que lo reemplazó; nulo si no es por eso. */
  repuestoPor: string | null;
}

/** De esos TAGs, los cancelados que no vuelven a servir (los reemplazó otro o se anuló su venta): la misma regla que al reactivarlos en la ficha. */
export async function noReactivables(m: EntityManager, privadaId: string, tagIds: readonly string[]): Promise<Map<string, SinVuelta>> {
  if (tagIds.length === 0) return new Map();
  const filas: { id: string; estado: string; repuesto: string | null; anulado: boolean }[] = await m.query(
    `SELECT g.id, g.estado_admin AS estado, (SELECT n.numero FROM tags n WHERE n.privada_id = $1 AND n.repone_a_tag_id = g.id ORDER BY n.creado_en DESC LIMIT 1) AS repuesto,
       EXISTS (SELECT 1 FROM tickets t WHERE t.privada_id = $1 AND t.id = g.creado_por_ticket_id AND t.estado = 'anulado') AS anulado
     FROM tags g WHERE g.privada_id = $1 AND g.id = ANY ($2::uuid[]) AND g.estado_admin = 'cancelado'`,
    [privadaId, tagIds],
  );
  return new Map(filas.flatMap((f) => {
    const porque = noReactivable({ estadoAdmin: f.estado, repuesto: f.repuesto !== null, anulado: f.anulado });
    return porque ? [[f.id, { porque, repuestoPor: porque === 'REPUESTO' ? f.repuesto : null }] as const] : [];
  }));
}

export const textoNoReactivable = (numero: string, porque: NoReactivable): string =>
  porque === 'ANULADO' ? `Se anuló el ticket que dio de alta el TAG ${numero}: importar no lo vuelve a activar.` : `Al TAG ${numero} lo reemplazó otro: importar no lo vuelve a activar.`;

export type Tramite = 'pago' | 'solicitud';

/**
 * De esos TAGs, los que tienen algo a medias con quien los tiene hoy: un pago en línea abierto (suyo o de su casa), o una solicitud pendiente del TAG, de su
 * casa o de un ticket que lo cobró o lo dio de alta.
 */
export async function enTramite(m: EntityManager, privadaId: string, tagIds: readonly string[]): Promise<Map<string, Tramite>> {
  if (tagIds.length === 0) return new Map();
  const filas: { id: string; pago: boolean; solicitud: boolean }[] = await m.query(
    `SELECT g.id,
       EXISTS (SELECT 1 FROM pagos_en_linea p WHERE p.privada_id = $1 AND p.estado IN ('creando', 'pendiente') AND (p.titular_id = g.titular_id OR p.unidad_id = d.unidad_id)) AS pago,
       EXISTS (SELECT 1 FROM solicitudes s WHERE s.privada_id = $1 AND s.estado = 'pendiente' AND (s.tag_id = g.id OR s.unidad_id = d.unidad_id OR s.ticket_id = g.creado_por_ticket_id
         OR EXISTS (SELECT 1 FROM ticket_renglones r WHERE r.privada_id = $1 AND r.ticket_id = s.ticket_id AND r.tag_id = g.id))) AS solicitud
     FROM tags g JOIN titulares d ON d.id = g.titular_id WHERE g.privada_id = $1 AND g.id = ANY ($2::uuid[])`,
    [privadaId, tagIds],
  );
  return new Map(filas.filter((f) => f.pago || f.solicitud).map((f) => [f.id, f.pago ? 'pago' : 'solicitud']));
}

export const textoTramite = (numero: string, de: string, t: Tramite): string =>
  `El TAG ${numero} es de ${de} y tiene ${t === 'pago' ? 'un pago en línea en curso' : 'una solicitud pendiente'}: no se mueve hasta que se resuelva.`;

/**
 * De esos números, los que una importación ya pasó de una persona a otra (su bitácora `soltar_numero`). Su Historial no se vuelve a escribir: el de antes sigue
 * con quien los tuvo y el ingreso se contaría dos veces.
 */
export async function movidosAntes(m: EntityManager, privadaId: string, numeros: readonly string[]): Promise<Set<string>> {
  if (numeros.length === 0) return new Set();
  const filas: { numero: string }[] = await m.query(
    `SELECT DISTINCT g.numero FROM tags g WHERE g.privada_id = $1 AND NOT g.asignacion_actual AND g.numero = ANY ($2::bpchar[])
       AND EXISTS (SELECT 1 FROM bitacora b WHERE b.privada_id = $1 AND b.entidad = 'tag' AND b.entidad_id = g.id::text AND b.accion = 'soltar_numero' AND b.despues->>'causa' = 'importacion')`,
    [privadaId, numeros],
  );
  return new Set(filas.map((f) => f.numero));
}
