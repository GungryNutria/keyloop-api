import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Conversión de tipo del titular (spec 005, R-4, R-5, R-7): desde qué fecha un TAG dejó de cobrarse por el cambio de tipo.
 * Sin backfill: los TAGs existentes quedan con nulo (no hay adeudo previo que mostrar).
 */
export class ConversionTipo1797274900000 implements MigrationInterface {
  name = 'ConversionTipo1797274900000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query('ALTER TABLE tags ADD COLUMN sin_cobro_desde date NULL');
    await q.query('ALTER TABLE tags ADD CONSTRAINT tags_sin_cobro_desde_ck CHECK (sin_cobro_desde IS NULL OR sin_cobro)');
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query('ALTER TABLE tags DROP CONSTRAINT tags_sin_cobro_desde_ck');
    await q.query('ALTER TABLE tags DROP COLUMN sin_cobro_desde');
  }
}
