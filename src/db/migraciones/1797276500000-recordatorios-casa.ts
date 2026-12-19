import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Spec 021 (T-3b, decisión del Chief): en cobro por casa, UN solo aviso por casa, periodo y tipo. Escrita a mano e idempotente.
 * - `recordatorios_envios.unidad_id` (FK a la casa de la misma privada): nulo en un aviso por TAG; la casa en un aviso de casa.
 * - La llave de idempotencia se parte en dos UNIQUE parciales:
 *   - `recordatorios_envios_uq` (titular, periodo, tipo) solo sin casa (era una restricción UNIQUE; conserva el nombre);
 *   - `recordatorios_envios_casa_uq` (casa, periodo, tipo) con casa: el destinatario puede cambiar entre corridas (otro titular de la casa),
 *     pero la fila es la misma y nunca salen dos avisos de la casa.
 * `down` se niega si ya hay avisos de casa (no los borra en silencio ni deja dos filas que choquen con la restricción vieja).
 */
export class RecordatoriosCasa1797276500000 implements MigrationInterface {
  name = 'RecordatoriosCasa1797276500000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query('ALTER TABLE recordatorios_envios ADD COLUMN IF NOT EXISTS unidad_id uuid');
    await q.query('ALTER TABLE recordatorios_envios DROP CONSTRAINT IF EXISTS recordatorios_envios_unidad_id_fk');
    await q.query('ALTER TABLE recordatorios_envios ADD CONSTRAINT recordatorios_envios_unidad_id_fk FOREIGN KEY (privada_id, unidad_id) REFERENCES unidades (privada_id, id)');
    await q.query('ALTER TABLE recordatorios_envios DROP CONSTRAINT IF EXISTS recordatorios_envios_uq');
    await q.query('DROP INDEX IF EXISTS recordatorios_envios_uq');
    await q.query('CREATE UNIQUE INDEX recordatorios_envios_uq ON recordatorios_envios (titular_id, periodo, tipo) WHERE unidad_id IS NULL');
    await q.query('DROP INDEX IF EXISTS recordatorios_envios_casa_uq');
    await q.query('CREATE UNIQUE INDEX recordatorios_envios_casa_uq ON recordatorios_envios (unidad_id, periodo, tipo) WHERE unidad_id IS NOT NULL');
  }

  public async down(q: QueryRunner): Promise<void> {
    // Con FORCE el dueño no ve filas: se quita para la comprobación, en el mismo DO (si falla, se revierte con ella).
    await q.query(`DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'recordatorios_envios' AND column_name = 'unidad_id') THEN
        EXECUTE 'ALTER TABLE recordatorios_envios NO FORCE ROW LEVEL SECURITY';
        IF EXISTS (SELECT 1 FROM recordatorios_envios WHERE unidad_id IS NOT NULL) THEN
          RAISE EXCEPTION 'Hay avisos de casa: no se revierte la migración de recordatorios por casa' USING ERRCODE = '55000';
        END IF;
        EXECUTE 'ALTER TABLE recordatorios_envios FORCE ROW LEVEL SECURITY';
      END IF;
    END $$`);
    await q.query('DROP INDEX IF EXISTS recordatorios_envios_casa_uq');
    // Primero la restricción (si un down anterior ya la puso, su índice no se puede tirar con DROP INDEX), luego el índice parcial.
    await q.query('ALTER TABLE recordatorios_envios DROP CONSTRAINT IF EXISTS recordatorios_envios_uq');
    await q.query('DROP INDEX IF EXISTS recordatorios_envios_uq');
    await q.query('ALTER TABLE recordatorios_envios ADD CONSTRAINT recordatorios_envios_uq UNIQUE (titular_id, periodo, tipo)');
    await q.query('ALTER TABLE recordatorios_envios DROP CONSTRAINT IF EXISTS recordatorios_envios_unidad_id_fk');
    await q.query('ALTER TABLE recordatorios_envios DROP COLUMN IF EXISTS unidad_id');
  }
}
