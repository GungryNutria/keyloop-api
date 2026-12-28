import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Ticket de entrega (spec 042). Aditiva e idempotente:
 * - `tickets.entrega_tipo`: el tipo del titular si no pagaba mensualidad al emitirse (`personal_especial` o `visita_programada`); nulo en los demás
 *   y en todos los de antes. Queda congelado: de él salen la leyenda y el título del impreso, aunque el titular cambie de tipo después.
 * - `tickets_total_positivo_ck` admite $0 solo con `entrega_tipo`, sin descuento, ajuste ni saldo. Ningún otro ticket puede valer $0.
 * `down` falla con 55000 si ya hay tickets de estos: el de $0 no cabría y los demás perderían su leyenda.
 */
export class TicketEntrega1797279300000 implements MigrationInterface {
  name = 'TicketEntrega1797279300000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query('ALTER TABLE tickets ADD COLUMN IF NOT EXISTS entrega_tipo text NULL');
    for (const c of ['tickets_entrega_tipo_ck', 'tickets_total_positivo_ck']) await q.query(`ALTER TABLE tickets DROP CONSTRAINT IF EXISTS ${c}`);
    await q.query("ALTER TABLE tickets ADD CONSTRAINT tickets_entrega_tipo_ck CHECK (entrega_tipo IS NULL OR (entrega_tipo IN ('personal_especial', 'visita_programada') AND metodo <> 'en_linea'))");
    await q.query(`ALTER TABLE tickets ADD CONSTRAINT tickets_total_positivo_ck CHECK (
      total_centavos > 0 OR (total_centavos = 0 AND entrega_tipo IS NOT NULL AND descuento_centavos = 0 AND ajuste_centavos = 0))`);
  }

  public async down(q: QueryRunner): Promise<void> {
    // Con FORCE el dueño no ve filas: se quita para comprobar, en el mismo DO (si falla, se revierte con él).
    await q.query(`DO $$ DECLARE hay boolean; BEGIN
      IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'tickets' AND column_name = 'entrega_tipo') THEN
        EXECUTE 'ALTER TABLE tickets NO FORCE ROW LEVEL SECURITY';
        EXECUTE 'SELECT EXISTS (SELECT 1 FROM tickets WHERE entrega_tipo IS NOT NULL)' INTO hay;
        IF hay THEN
          RAISE EXCEPTION 'Hay tickets de entrega: no se revierte la migración' USING ERRCODE = '55000';
        END IF;
        EXECUTE 'ALTER TABLE tickets FORCE ROW LEVEL SECURITY';
      END IF;
    END $$`);
    for (const c of ['tickets_entrega_tipo_ck', 'tickets_total_positivo_ck']) await q.query(`ALTER TABLE tickets DROP CONSTRAINT IF EXISTS ${c}`);
    await q.query('ALTER TABLE tickets ADD CONSTRAINT tickets_total_positivo_ck CHECK (total_centavos > 0)');
    await q.query('ALTER TABLE tickets DROP COLUMN IF EXISTS entrega_tipo');
  }
}
