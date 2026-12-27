import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Spec 041, I1: una fila de `tags` es una asignación (una entrega a una persona), no el plástico: el mismo número puede tener varias, y
 * solo una es la actual. Tickets, pagado hasta e historial cuelgan de `tags.id`, así que la anterior se queda como estaba.
 * - `tags.asignacion_actual boolean NOT NULL DEFAULT true`: todo lo existente es la asignación actual de su número.
 * - `tags_numero_uq` pasa a parcial (`WHERE asignacion_actual`), con el mismo nombre. Un `ON CONFLICT (privada_id, numero)` debe repetir el predicado.
 * - `tags_asignacion_actual_ck`: una fila que ya no es la actual está cancelada.
 * Bloqueo: recrear el índice impide escribir en `tags` mientras se construye (miles de filas: milisegundos). Idempotente.
 */
export class AsignacionActual1797279100000 implements MigrationInterface {
  name = 'AsignacionActual1797279100000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query('ALTER TABLE tags ADD COLUMN IF NOT EXISTS asignacion_actual boolean NOT NULL DEFAULT true');
    await q.query('ALTER TABLE tags DROP CONSTRAINT IF EXISTS tags_asignacion_actual_ck');
    await q.query("ALTER TABLE tags ADD CONSTRAINT tags_asignacion_actual_ck CHECK (asignacion_actual OR estado_admin = 'cancelado')");
    await q.query('DROP INDEX IF EXISTS tags_numero_uq');
    await q.query('CREATE UNIQUE INDEX tags_numero_uq ON tags (privada_id, numero) WHERE asignacion_actual');
  }

  /** Falla con 55000 si algún número ya se reasignó: el único total no cabría y borrar la fila anterior perdería su historia. */
  public async down(q: QueryRunner): Promise<void> {
    // Con FORCE el dueño no ve filas: se quita para comprobar, en el mismo DO (si falla, se revierte con él).
    await q.query(`DO $$ DECLARE hay boolean; BEGIN
      IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'tags' AND column_name = 'asignacion_actual') THEN
        EXECUTE 'ALTER TABLE tags NO FORCE ROW LEVEL SECURITY';
        EXECUTE 'SELECT EXISTS (SELECT 1 FROM tags WHERE NOT asignacion_actual)' INTO hay;
        IF hay THEN
          RAISE EXCEPTION 'Hay números de TAG reasignados: no se revierte la asignación actual' USING ERRCODE = '55000';
        END IF;
        EXECUTE 'ALTER TABLE tags FORCE ROW LEVEL SECURITY';
      END IF;
    END $$`);
    await q.query('DROP INDEX IF EXISTS tags_numero_uq');
    await q.query('ALTER TABLE tags DROP CONSTRAINT IF EXISTS tags_asignacion_actual_ck');
    await q.query('ALTER TABLE tags DROP COLUMN IF EXISTS asignacion_actual');
    await q.query('CREATE UNIQUE INDEX tags_numero_uq ON tags (privada_id, numero)');
  }
}
