import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Suspender (spec 019, PR-1). Escrita a mano. No toca datos:
 * - `tags.suspendido_desde` y `unidades.suspendida_desde` (date, día 1, nulas): periodo S0 desde el que no se cobra. Es una
 *   etiqueta de periodo (como `pagado_hasta`), no una fecha real. En una privada por casa la fuente es la unidad y `espejarCasa`
 *   la copia a sus TAGs cubiertos.
 * - `suspendido_vigente(desde, hoy, dia)`: la suspensión ya empezó (desde ≤ el periodo de `hoy` con día de inicio `dia`). Replica
 *   `core/suspendido.ts#suspendidoVigente`; `test/suspendido-vigente.e2e-spec.ts` compara las dos.
 * - `tags.reanudado_periodo` y `unidades.reanudada_periodo` (date, día 1, nulas): periodo en que se reanudó. `reanudado_vigente`
 *   replica `core/suspendido.ts#reanudadoVigente`: en ese periodo, debiendo solo ese periodo, SUSPENDER cuenta como la ventana
 *   de pago (reanudar es una reactivación).
 * El enum `estado_cobranza` no cambia. Idempotente (IF NOT EXISTS / IF EXISTS / OR REPLACE); `down` es simétrico.
 */
export class Suspender1797275900000 implements MigrationInterface {
  name = 'Suspender1797275900000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query('ALTER TABLE tags ADD COLUMN IF NOT EXISTS suspendido_desde date NULL');
    await q.query('ALTER TABLE tags DROP CONSTRAINT IF EXISTS tags_suspendido_desde_ck');
    await q.query('ALTER TABLE tags ADD CONSTRAINT tags_suspendido_desde_ck CHECK (extract(day FROM suspendido_desde) = 1)');
    await q.query('ALTER TABLE unidades ADD COLUMN IF NOT EXISTS suspendida_desde date NULL');
    await q.query('ALTER TABLE unidades DROP CONSTRAINT IF EXISTS unidades_suspendida_desde_ck');
    await q.query('ALTER TABLE unidades ADD CONSTRAINT unidades_suspendida_desde_ck CHECK (extract(day FROM suspendida_desde) = 1)');
    // Mismo periodo que core/meses.ts#periodoDe: el mes de hoy − (D − 1).
    await q.query(`
      CREATE OR REPLACE FUNCTION suspendido_vigente(desde date, hoy date, dia integer)
      RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
        SELECT desde IS NOT NULL AND desde <= date_trunc('month', hoy - (dia - 1))::date
      $$`);
    await q.query('GRANT EXECUTE ON FUNCTION suspendido_vigente(date, date, integer) TO keyloop_app');
    await q.query('ALTER TABLE tags ADD COLUMN IF NOT EXISTS reanudado_periodo date NULL');
    await q.query('ALTER TABLE tags DROP CONSTRAINT IF EXISTS tags_reanudado_periodo_ck');
    await q.query('ALTER TABLE tags ADD CONSTRAINT tags_reanudado_periodo_ck CHECK (extract(day FROM reanudado_periodo) = 1)');
    await q.query('ALTER TABLE unidades ADD COLUMN IF NOT EXISTS reanudada_periodo date NULL');
    await q.query('ALTER TABLE unidades DROP CONSTRAINT IF EXISTS unidades_reanudada_periodo_ck');
    await q.query('ALTER TABLE unidades ADD CONSTRAINT unidades_reanudada_periodo_ck CHECK (extract(day FROM reanudada_periodo) = 1)');
    // Mismo periodo que core/meses.ts#periodoDe; pagado = el periodo anterior al de la reanudación.
    await q.query(`
      CREATE OR REPLACE FUNCTION reanudado_vigente(reanudado date, pagado date, hoy date, dia integer)
      RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
        SELECT reanudado IS NOT NULL AND pagado IS NOT NULL
          AND reanudado = date_trunc('month', hoy - (dia - 1))::date
          AND pagado = (reanudado - interval '1 month')::date
      $$`);
    await q.query('GRANT EXECUTE ON FUNCTION reanudado_vigente(date, date, date, integer) TO keyloop_app');
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query('DROP FUNCTION IF EXISTS reanudado_vigente(date, date, date, integer)');
    await q.query('ALTER TABLE unidades DROP CONSTRAINT IF EXISTS unidades_reanudada_periodo_ck');
    await q.query('ALTER TABLE unidades DROP COLUMN IF EXISTS reanudada_periodo');
    await q.query('ALTER TABLE tags DROP CONSTRAINT IF EXISTS tags_reanudado_periodo_ck');
    await q.query('ALTER TABLE tags DROP COLUMN IF EXISTS reanudado_periodo');
    await q.query('DROP FUNCTION IF EXISTS suspendido_vigente(date, date, integer)');
    await q.query('ALTER TABLE unidades DROP CONSTRAINT IF EXISTS unidades_suspendida_desde_ck');
    await q.query('ALTER TABLE unidades DROP COLUMN IF EXISTS suspendida_desde');
    await q.query('ALTER TABLE tags DROP CONSTRAINT IF EXISTS tags_suspendido_desde_ck');
    await q.query('ALTER TABLE tags DROP COLUMN IF EXISTS suspendido_desde');
  }
}
