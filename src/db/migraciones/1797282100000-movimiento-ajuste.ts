import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * El movimiento de cada solicitud de ajuste del corte (SCRUM-91): lo que metió o quitó esa solicitud, no el ajuste acumulado (`monto_centavos`,
 * `ajuste_desglose`), que es lo que se aplica al autorizarla. Escrita a mano; solo agrega columnas y no toca filas.
 * - `movimiento_centavos` y `movimiento_desglose` (con signo, sin ceros; NULL si el corte no tiene desglose). Las solicitudes de antes, y las que
 *   cree la versión anterior de la API mientras convivan, quedan en NULL: no se adivinan.
 * - El CHECK no usa `suma_desglose()`: ir de quitar a meter el tope de piezas da 6 cifras, y esa función admite 5.
 * GRANT y RLS son los de la tabla. La versión anterior funciona con las columnas puestas: volver a ella no pide `down`, que falla con 55000 si
 * perdería algún movimiento.
 */
const LLAVES = [100000, 50000, 20000, 10000, 5000, 2000, 1000, 500, 200, 100, 50];
const SUMA = LLAVES.map((x) => `coalesce((movimiento_desglose ->> '${x}')::bigint, 0) * ${x}`).join(' + ');

export class MovimientoAjuste1797282100000 implements MigrationInterface {
  name = 'MovimientoAjuste1797282100000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query('ALTER TABLE solicitudes ADD COLUMN movimiento_centavos bigint, ADD COLUMN movimiento_desglose jsonb');
    await q.query(`ALTER TABLE solicitudes ADD CONSTRAINT solicitudes_movimiento_ck CHECK (
      num_nonnulls(movimiento_centavos, movimiento_desglose) = 0
      OR (tipo = 'cierre_ajuste' AND movimiento_centavos IS NOT NULL AND CASE
        WHEN movimiento_desglose IS NULL THEN movimiento_centavos <> 0
        WHEN jsonb_typeof(movimiento_desglose) <> 'object' THEN false
        ELSE movimiento_desglose <> '{}' AND movimiento_desglose - ARRAY[${LLAVES.map((x) => `'${x}'`).join(', ')}] = '{}' AND ${SUMA} = movimiento_centavos END))`);
  }

  public async down(q: QueryRunner): Promise<void> {
    // Con FORCE el dueño no ve filas (no tiene política): sin quitarlo, la comprobación pasaría siempre.
    await q.query('ALTER TABLE solicitudes NO FORCE ROW LEVEL SECURITY');
    await q.query(`DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM solicitudes WHERE movimiento_centavos IS NOT NULL) THEN
        RAISE EXCEPTION 'Hay ajustes con su movimiento guardado: no se revierte la migración' USING ERRCODE = '55000';
      END IF; END $$`);
    await q.query('ALTER TABLE solicitudes FORCE ROW LEVEL SECURITY');
    await q.query('ALTER TABLE solicitudes DROP CONSTRAINT solicitudes_movimiento_ck, DROP COLUMN movimiento_centavos, DROP COLUMN movimiento_desglose');
  }
}
