import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Índice `renglones_ticket (privada_id, ticket_id)` sobre `ticket_renglones` (seguimiento de la spec 037). `ticketsDelDia` (reporte de
 * cierre) une los tickets del día con sus renglones por `privada_id` + `ticket_id`, y la tabla solo tenía índices por TAG y por casa
 * (`renglones_tag_hasta`, `renglones_unidad_hasta`): el plan recorría la tabla entera (medido con datos sintéticos: 413 ms contra 9.8 ms
 * con el índice). Las FK de `ticket_renglones` no crean índice solas en Postgres.
 *
 * Bloqueo: `CREATE INDEX` sin `CONCURRENTLY` toma SHARE sobre `ticket_renglones` mientras se construye: las lecturas siguen, las
 * escrituras (cobros, anulaciones) esperan. `CONCURRENTLY` no corre dentro de la transacción de la migración; con la tabla chica (decenas
 * de miles de filas) la construcción tarda milisegundos. Aditiva e idempotente; `down` quita solo el índice.
 */
export class IndiceRenglonesTicket1797278800000 implements MigrationInterface {
  name = 'IndiceRenglonesTicket1797278800000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query('CREATE INDEX IF NOT EXISTS renglones_ticket ON ticket_renglones (privada_id, ticket_id)');
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query('DROP INDEX IF EXISTS renglones_ticket');
  }
}
