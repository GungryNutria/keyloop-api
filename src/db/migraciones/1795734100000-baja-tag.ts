import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * TAGs dados de baja (003, REQ-21): `tags.baja_en` guarda cuándo pasó un TAG a `cancelado`.
 * - Los TAGs ya cancelados toman `actualizado_en` (fecha aproximada: el estado no guardaba la fecha de baja).
 * - Un disparador llena `baja_en` en TODO paso a `cancelado` (estado administrativo, baja del titular, reposición,
 *   anulación, importación) y lo limpia si el TAG sale de `cancelado` (anulación de una reposición, REQ-29); así ninguna
 *   vía de escritura puede olvidarlo.
 */
export class BajaTag1795734100000 implements MigrationInterface {
  name = 'BajaTag1795734100000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query('ALTER TABLE tags ADD COLUMN baja_en timestamptz NULL');
    // Sin FORCE el dueño ve las filas (con FORCE y sin política propia no vería ninguna; ver campos-opcionales).
    await q.query('ALTER TABLE tags NO FORCE ROW LEVEL SECURITY');
    await q.query("UPDATE tags SET baja_en = actualizado_en WHERE estado_admin = 'cancelado'");
    await q.query('ALTER TABLE tags FORCE ROW LEVEL SECURITY');
    await q.query(`
      CREATE FUNCTION tags_baja_en() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        -- Fuera de 'cancelado' baja_en es siempre nulo, así que al entrar a 'cancelado' toma la hora actual.
        IF NEW.estado_admin = 'cancelado' THEN NEW.baja_en := COALESCE(NEW.baja_en, now()); ELSE NEW.baja_en := NULL; END IF;
        RETURN NEW;
      END $$`);
    await q.query('CREATE TRIGGER tags_baja_en_tg BEFORE INSERT OR UPDATE OF estado_admin ON tags FOR EACH ROW EXECUTE FUNCTION tags_baja_en()');
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query('DROP TRIGGER tags_baja_en_tg ON tags');
    await q.query('DROP FUNCTION tags_baja_en()');
    await q.query('ALTER TABLE tags DROP COLUMN baja_en');
  }
}
