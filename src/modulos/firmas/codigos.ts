import type { EntityManager } from 'typeorm';

/**
 * Los códigos de firma de un usuario cambian con este candado: así ninguno nace mientras se le quita el acceso. La misma llave está en la función
 * `acceso_cambiar_contrasena` (migración `1797279800000`). Va antes que cualquier fila.
 */
export const candadoCodigos = (m: EntityManager, usuarioId: string): Promise<unknown> => m.query("SELECT pg_advisory_xact_lock(hashtext('codigo-firma:' || $1::text))", [usuarioId]);

/**
 * Cancela los códigos vivos que creó, salvo los de `conserva`. Se llama antes de actualizar al usuario: la firma en curso toma el código y luego al
 * usuario, y al revés se trabarían.
 */
export async function cancelarCodigosDe(m: EntityManager, usuarioId: string, por: string, conserva: string[] = []): Promise<void> {
  await candadoCodigos(m, usuarioId);
  await m.query(
    `UPDATE enlaces_firma SET cancelado_en = now(), actualizado_en = now(), actualizado_por = $2
     WHERE id IN (SELECT id FROM enlaces_firma WHERE creado_por = $1 AND cancelado_en IS NULL AND privada_id <> ALL($3::uuid[]) ORDER BY id FOR NO KEY UPDATE)`,
    [usuarioId, por, conserva],
  );
}
