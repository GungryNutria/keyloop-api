import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Historial de solicitudes (spec 035, T-3): `GET /solicitudes/historial` lista las resueltas de una privada por `resuelta_en` descendente.
 * Índice parcial (solo las resueltas, que son la mayoría de la tabla al paso del tiempo y las únicas que el Historial lee), con el mismo
 * orden de la consulta para que el `ORDER BY ... LIMIT` salga del índice sin ordenar. Idempotente; `down` lo borra (no hay datos que perder).
 */
export class HistorialSolicitudes1797278600000 implements MigrationInterface {
  name = 'HistorialSolicitudes1797278600000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query("CREATE INDEX IF NOT EXISTS solicitudes_historial_idx ON solicitudes (privada_id, resuelta_en DESC, id DESC) WHERE estado <> 'pendiente'");
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query('DROP INDEX IF EXISTS solicitudes_historial_idx');
  }
}
