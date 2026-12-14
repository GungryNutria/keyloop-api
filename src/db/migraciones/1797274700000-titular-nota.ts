import { MigrationInterface, QueryRunner } from 'typeorm';

/** Nota del titular visible al cobrar (spec 004, R-6): texto libre de hasta 300 caracteres; nulo si no hay. */
export class TitularNota1797274700000 implements MigrationInterface {
  name = 'TitularNota1797274700000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query('ALTER TABLE titulares ADD COLUMN nota text');
    await q.query('ALTER TABLE titulares ADD CONSTRAINT titulares_nota_ck CHECK (nota IS NULL OR char_length(nota) <= 300)');
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query('ALTER TABLE titulares DROP CONSTRAINT titulares_nota_ck');
    await q.query('ALTER TABLE titulares DROP COLUMN nota');
  }
}
