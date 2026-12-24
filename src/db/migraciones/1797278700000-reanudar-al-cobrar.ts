import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Reanudar al cobrar (spec 036, T2): el ticket que paga un TAG o una casa suspendidos también los reactiva. Para poder anularlo y dejar
 * todo como estaba, el renglón guarda lo que la reactivación cambió: `suspendido_desde_anterior` (S0, el periodo en que se suspendió) y
 * `pagado_hasta_suspendido` (el pagado hasta que tenía suspendido, antes de recalcularlo; puede ser nulo si nunca pagó). El renglón conserva
 * en `pagado_hasta_anterior` el pagado hasta recalculado con el que se cobró. Solo los escribe el primer renglón de servicio del TAG
 * (`mensual`, `anual` o `ciclo`) o la cuota de la casa (`cuota_unidad`).
 *
 * Aditiva e idempotente: dos columnas `date` nulas (los renglones de antes quedan en nulo) y CHECKs. `down` las quita; los renglones
 * reanudados que hubiera pierden esos dos datos (no se pueden reconstruir) y su anulación ya no los regresaría a suspendidos.
 */
export class ReanudarAlCobrar1797278700000 implements MigrationInterface {
  name = 'ReanudarAlCobrar1797278700000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query('ALTER TABLE ticket_renglones ADD COLUMN IF NOT EXISTS suspendido_desde_anterior date, ADD COLUMN IF NOT EXISTS pagado_hasta_suspendido date');
    await q.query('ALTER TABLE ticket_renglones DROP CONSTRAINT IF EXISTS ticket_renglones_reanudo_ck');
    await q.query(`ALTER TABLE ticket_renglones ADD CONSTRAINT ticket_renglones_reanudo_ck CHECK (
      (suspendido_desde_anterior IS NULL AND pagado_hasta_suspendido IS NULL)
      OR (suspendido_desde_anterior IS NOT NULL
          AND tipo IN ('mensual', 'anual', 'ciclo', 'cuota_unidad')
          AND EXTRACT(DAY FROM suspendido_desde_anterior) = 1
          AND (pagado_hasta_suspendido IS NULL OR EXTRACT(DAY FROM pagado_hasta_suspendido) = 1))
    )`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query('ALTER TABLE ticket_renglones DROP CONSTRAINT IF EXISTS ticket_renglones_reanudo_ck');
    await q.query('ALTER TABLE ticket_renglones DROP COLUMN IF EXISTS pagado_hasta_suspendido, DROP COLUMN IF EXISTS suspendido_desde_anterior');
  }
}
