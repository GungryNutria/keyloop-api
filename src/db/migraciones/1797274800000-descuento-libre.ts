import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Descuento libre en el cobro (spec 006). Escrita a mano (`migracion:crear`), sin tablas nuevas ni cambios de RLS o GRANT:
 * - `tickets.descuento_detalle`: alcance del descuento libre (`total` o `tags` con el monto por TAG); nulo en los tickets
 *   anteriores y en los de catálogo, que no se tocan.
 * - CHECK `tickets_descuento_libre_ck`: un descuento libre no lleva `descuento_id` de catálogo, tiene monto y justificación.
 * - Índice único parcial: a lo más una solicitud `descuento_libre` por ticket.
 */
export class DescuentoLibre1797274800000 implements MigrationInterface {
  name = 'DescuentoLibre1797274800000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query('ALTER TABLE tickets ADD COLUMN descuento_detalle jsonb');
    await q.query(
      `ALTER TABLE tickets ADD CONSTRAINT tickets_descuento_libre_ck CHECK (
         descuento_detalle IS NULL OR (
           descuento_id IS NULL AND descuento_centavos > 0 AND btrim(coalesce(descuento_motivo, '')) <> ''
           AND (descuento_detalle->>'alcance' = 'total' OR (descuento_detalle->>'alcance' = 'tags' AND jsonb_typeof(descuento_detalle->'tags') = 'array'))
         ))`,
    );
    await q.query("CREATE UNIQUE INDEX solicitudes_descuento_libre_ticket_uq ON solicitudes (ticket_id) WHERE tipo = 'descuento_libre'");
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query('DROP INDEX IF EXISTS solicitudes_descuento_libre_ticket_uq');
    await q.query('ALTER TABLE tickets DROP CONSTRAINT IF EXISTS tickets_descuento_libre_ck');
    await q.query('ALTER TABLE tickets DROP COLUMN IF EXISTS descuento_detalle');
  }
}
