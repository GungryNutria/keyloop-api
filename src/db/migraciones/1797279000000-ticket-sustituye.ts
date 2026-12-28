import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Spec 040, parte B: el ticket que se cobra de nuevo en lugar de uno anulado guarda a cuál sustituye.
 * - `tickets.sustituye_ticket_id uuid` nula: los tickets de antes, los cobros normales y los de la pasarela quedan en nulo.
 * - FK `(privada_id, sustituye_ticket_id)`: solo a un ticket de la misma privada.
 * - `tickets_sustituye_ck`: un ticket no se sustituye a sí mismo.
 * - Único parcial `tickets_sustituye_uq`: un anulado tiene a lo más un sustituto, cuente o no como vigente. Si el sustituto se anula, el
 *   siguiente sustituye a ese (120 ← 121 ← 122), no al primero. Decide entre dos cajas que cobran a la vez (23505 → 409 `TICKET_YA_SUSTITUIDO`).
 * Que el sustituido esté anulado y sea del mismo titular lo valida la API. Aditiva e idempotente. `down` quita la columna: la liga se
 * pierde (el folio queda en la bitácora del ticket nuevo).
 */
export class TicketSustituye1797279000000 implements MigrationInterface {
  name = 'TicketSustituye1797279000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query('ALTER TABLE tickets ADD COLUMN IF NOT EXISTS sustituye_ticket_id uuid NULL');
    for (const nombre of ['tickets_sustituye_fk', 'tickets_sustituye_ck']) await q.query(`ALTER TABLE tickets DROP CONSTRAINT IF EXISTS ${nombre}`);
    await q.query('ALTER TABLE tickets ADD CONSTRAINT tickets_sustituye_fk FOREIGN KEY (privada_id, sustituye_ticket_id) REFERENCES tickets (privada_id, id)');
    await q.query('ALTER TABLE tickets ADD CONSTRAINT tickets_sustituye_ck CHECK (sustituye_ticket_id <> id)');
    await q.query('CREATE UNIQUE INDEX IF NOT EXISTS tickets_sustituye_uq ON tickets (privada_id, sustituye_ticket_id) WHERE sustituye_ticket_id IS NOT NULL');
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query('DROP INDEX IF EXISTS tickets_sustituye_uq');
    for (const nombre of ['tickets_sustituye_ck', 'tickets_sustituye_fk']) await q.query(`ALTER TABLE tickets DROP CONSTRAINT IF EXISTS ${nombre}`);
    await q.query('ALTER TABLE tickets DROP COLUMN IF EXISTS sustituye_ticket_id');
  }
}
