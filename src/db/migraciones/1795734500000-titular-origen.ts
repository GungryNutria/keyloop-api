import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Origen del titular (spec 003, REQ-46, T-29): `titulares.importacion_id` dice con qué importación se creó, para mostrar
 * "Importado el <fecha>" en la ficha. La importación lo llena desde ahora (solo al crear, nunca al actualizar).
 *
 * Backfill: a cada titular con `clave_externa` se le asigna la importación confirmada de su privada que lo creó, es decir,
 * la primera cuya vista previa se hizo antes que el titular y cuya confirmación fue después (el titular nace dentro de la
 * transacción de la confirmación, antes de que se escriba `confirmada_en`). Un titular de Keyloop que solo tomó su clave de
 * una importación se creó antes de su vista previa, así que queda sin origen.
 *
 * También crea el índice que hace barata la consulta del historial por documentos (`despues->>'titularId'`, REQ-47).
 * Los UPDATE se hacen con RLS sin FORCE, porque el dueño no tiene política y con FORCE no vería ninguna fila.
 */
export class TitularOrigen1795734500000 implements MigrationInterface {
  name = 'TitularOrigen1795734500000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query('ALTER TABLE titulares ADD COLUMN importacion_id uuid REFERENCES importaciones(id)');
    await q.query('ALTER TABLE titulares NO FORCE ROW LEVEL SECURITY');
    await q.query('ALTER TABLE importaciones NO FORCE ROW LEVEL SECURITY');
    await q.query(
      `UPDATE titulares t SET importacion_id = (
         SELECT i.id FROM importaciones i
          WHERE i.privada_id = t.privada_id AND i.estado = 'confirmada' AND i.creado_en <= t.creado_en AND i.confirmada_en >= t.creado_en
          ORDER BY i.confirmada_en LIMIT 1)
        WHERE t.clave_externa IS NOT NULL`,
    );
    await q.query('ALTER TABLE importaciones FORCE ROW LEVEL SECURITY');
    await q.query('ALTER TABLE titulares FORCE ROW LEVEL SECURITY');
    await q.query('CREATE INDEX titulares_importacion ON titulares (importacion_id) WHERE importacion_id IS NOT NULL');
    await q.query("CREATE INDEX bitacora_documento_titular ON bitacora ((despues->>'titularId')) WHERE entidad = 'documento'");
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query('DROP INDEX bitacora_documento_titular');
    await q.query('DROP INDEX titulares_importacion');
    await q.query('ALTER TABLE titulares DROP COLUMN importacion_id');
  }
}
