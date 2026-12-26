import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Alta de titular idempotente (spec 038, fix 2): `POST /titulares` acepta la cabecera opcional `Idempotency-Key` (patrón de gastos). Si se
 * pierde la respuesta y se repite Guardar, la misma llave devuelve la ficha ya creada en vez de dar de alta a la persona dos veces.
 * - `titulares.idempotency_key text` nula: los titulares de antes, los del ticket (que no manda llave) y los de una web que no la envía quedan en nulo.
 * - Índice único `titulares_idempotencia_uq (privada_id, idempotency_key)`: Postgres trata los nulos como distintos, así que solo cuenta cuando hay llave.
 *   La misma llave en otra privada es otro alta; dos altas simultáneas con la misma llave chocan en este índice (23505) y la API responde 409.
 * Aditiva e idempotente. `down` quita el índice y la columna; las llaves guardadas se pierden (no hay datos que reconstruir).
 */
export class TitularIdempotencia1797278900000 implements MigrationInterface {
  name = 'TitularIdempotencia1797278900000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query('ALTER TABLE titulares ADD COLUMN IF NOT EXISTS idempotency_key text');
    await q.query('CREATE UNIQUE INDEX IF NOT EXISTS titulares_idempotencia_uq ON titulares (privada_id, idempotency_key)');
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query('DROP INDEX IF EXISTS titulares_idempotencia_uq');
    await q.query('ALTER TABLE titulares DROP COLUMN IF EXISTS idempotency_key');
  }
}
