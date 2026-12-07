import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Reposición activa y TAG nuevo con número (003, REQ-24 a REQ-29). No mueve datos (REQ-30: los TAGs que ya estaban en
 * PENDIENTE DE ACTIVAR se quedan como están).
 * - `ticket_renglones.estado_admin_anterior`: el estado (`activo` o `sacado`) que tenía el TAG anterior de una
 *   reposición, para devolverlo a ese estado si se anula el ticket (REQ-29).
 * - `tags.creado_por_ticket_id`: el ticket que dio de alta el TAG (TAG nuevo o reposición), para saber qué cancelar al
 *   anular sin adivinar.
 */
export class ReposicionActiva1795734300000 implements MigrationInterface {
  name = 'ReposicionActiva1795734300000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query('ALTER TABLE ticket_renglones ADD COLUMN estado_admin_anterior text NULL');
    await q.query("ALTER TABLE ticket_renglones ADD CONSTRAINT ticket_renglones_estado_admin_anterior_ck CHECK (estado_admin_anterior IN ('activo', 'sacado'))");
    await q.query('ALTER TABLE tags ADD COLUMN creado_por_ticket_id uuid NULL');
    await q.query('ALTER TABLE tags ADD CONSTRAINT tags_creado_por_ticket_id_fk FOREIGN KEY (privada_id, creado_por_ticket_id) REFERENCES tickets (privada_id, id)');
    await q.query('CREATE INDEX tags_creado_por_ticket_ix ON tags (privada_id, creado_por_ticket_id) WHERE creado_por_ticket_id IS NOT NULL');
    await q.query('CREATE INDEX tags_repone_a_ix ON tags (privada_id, repone_a_tag_id) WHERE repone_a_tag_id IS NOT NULL');
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query('DROP INDEX tags_repone_a_ix');
    await q.query('DROP INDEX tags_creado_por_ticket_ix');
    await q.query('ALTER TABLE tags DROP CONSTRAINT tags_creado_por_ticket_id_fk');
    await q.query('ALTER TABLE tags DROP COLUMN creado_por_ticket_id');
    await q.query('ALTER TABLE ticket_renglones DROP CONSTRAINT ticket_renglones_estado_admin_anterior_ck');
    await q.query('ALTER TABLE ticket_renglones DROP COLUMN estado_admin_anterior');
  }
}
