import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Spec 017 (S-5, follow-up): `panel_personas.numero_nombre` ya no se usa (Person Name sale del Person ID) y las filas nuevas
 * guardan 0. Se le pone `DEFAULT 0` para que el INSERT no tenga que mandarlo. Conservadora: no se borra la columna ni se toca
 * su NOT NULL ni el CHECK `panel_personas_numeros_ck` (0..99999), y no cambia datos. Slot 1797275750000: entre
 * `1797275700000-dias-para-pagar` y el `1797275800000-fin-sacado` reservado (T-0, D-12). `down` quita el default.
 */
export class PanelNumeroNombreDefault1797275750000 implements MigrationInterface {
  name = 'PanelNumeroNombreDefault1797275750000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query('ALTER TABLE "panel_personas" ALTER COLUMN "numero_nombre" SET DEFAULT 0');
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query('ALTER TABLE "panel_personas" ALTER COLUMN "numero_nombre" DROP DEFAULT');
  }
}
