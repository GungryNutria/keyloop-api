import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Baja lógica de calles (spec 004, R-1): `keyloop_app` no tiene DELETE, así que "eliminar" es `estado = 'baja'`.
 * El nombre solo es único entre las calles activas, para poder reutilizarlo tras la baja.
 * Escrita a mano: `migracion:generar` no conoce el índice parcial ni el CHECK y emitiría sus DROP.
 */
export class CallesBaja1797274600000 implements MigrationInterface {
  name = 'CallesBaja1797274600000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query("ALTER TABLE calles ADD COLUMN estado text NOT NULL DEFAULT 'activa'");
    await q.query("ALTER TABLE calles ADD CONSTRAINT calles_estado_ck CHECK (estado IN ('activa', 'baja'))");
    await q.query('DROP INDEX calles_nombre_uq');
    await q.query("CREATE UNIQUE INDEX calles_nombre_uq ON calles (privada_id, nombre_norm) WHERE estado = 'activa'");
  }

  public async down(q: QueryRunner): Promise<void> {
    // Falla si ya hay dos calles con el mismo nombre (una en baja): es lo esperado, no se pierden datos en silencio.
    await q.query('DROP INDEX calles_nombre_uq');
    await q.query('CREATE UNIQUE INDEX calles_nombre_uq ON calles (privada_id, nombre_norm)');
    await q.query('ALTER TABLE calles DROP CONSTRAINT calles_estado_ck');
    await q.query('ALTER TABLE calles DROP COLUMN estado');
  }
}
