import { MigrationInterface, QueryRunner } from 'typeorm';

const RANGO = "primero ~ '^[0-9]{8}$' AND ultimo ~ '^[0-9]{8}$' AND agregados BETWEEN 0 AND ultimo::int - primero::int + 1 AND quitados BETWEEN 0 AND agregados";
const regla = (q: QueryRunner, tabla: string, nombre: string, check: string) => q.query(`ALTER TABLE ${tabla} DROP CONSTRAINT IF EXISTS ${nombre}, ADD CONSTRAINT ${nombre} CHECK (${check})`);

/**
 * Inventario base (spec 049). Aditiva e idempotente; no cambia ninguna fila:
 * - `inventario_bloques.tipo`: `bloque` (un paquete en la mano, de hasta 1,000 números seguidos) o `base` (rellena huecos y genera los siguientes, sin tope de
 *   rango). `rellenados`: cuántos de sus `agregados` salieron de huecos. `pasados`: cuántos dejaron de ser suyos al registrar un paquete real que los trae.
 * - `inventario_bloques.generados`: de los `agregados` de un paquete, cuántos venían de un inventario base.
 * - `inventario_tags.origen` admite `generado`: nació con un inventario base y, como `bloque`, lleva su bloque.
 * La versión anterior de la API trabaja sobre esta base: sus bloques toman `tipo` por omisión y un inventario base es para ella un bloque más.
 * `down` falla con 55000 si ya hay un inventario base: perdería qué números se generaron.
 */
export class InventarioBase1797279900000 implements MigrationInterface {
  name = 'InventarioBase1797279900000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query("ALTER TABLE inventario_bloques ADD COLUMN IF NOT EXISTS tipo text NOT NULL DEFAULT 'bloque', ADD COLUMN IF NOT EXISTS rellenados integer NOT NULL DEFAULT 0, ADD COLUMN IF NOT EXISTS pasados integer NOT NULL DEFAULT 0, ADD COLUMN IF NOT EXISTS generados integer NOT NULL DEFAULT 0");
    await regla(q, 'inventario_bloques', 'inventario_bloques_tipo_ck', "tipo IN ('bloque', 'base')");
    await regla(q, 'inventario_bloques', 'inventario_bloques_rellenados_ck', "rellenados BETWEEN 0 AND agregados AND (tipo = 'base' OR rellenados = 0)");
    await regla(q, 'inventario_bloques', 'inventario_bloques_pasados_ck', "pasados BETWEEN 0 AND agregados - quitados AND (tipo = 'base' OR pasados = 0)");
    await regla(q, 'inventario_bloques', 'inventario_bloques_generados_ck', "generados BETWEEN 0 AND agregados AND (tipo = 'bloque' OR generados = 0)");
    await regla(q, 'inventario_bloques', 'inventario_bloques_rango_ck', `${RANGO} AND ultimo >= primero AND (tipo = 'base' OR ultimo::int - primero::int <= 999)`);
    await regla(q, 'inventario_tags', 'inventario_tags_origen_ck', "origen IN ('existente', 'importacion', 'bloque', 'generado') AND (origen IN ('bloque', 'generado')) = (bloque_id IS NOT NULL)");
  }

  public async down(q: QueryRunner): Promise<void> {
    // Con FORCE el dueño no ve filas: se quita para comprobar, en el mismo DO (si falla, se revierte con él).
    await q.query(`DO $$ DECLARE hay boolean; BEGIN
      IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'inventario_bloques' AND column_name = 'tipo') THEN
        EXECUTE 'ALTER TABLE inventario_bloques NO FORCE ROW LEVEL SECURITY';
        EXECUTE 'SELECT EXISTS (SELECT 1 FROM inventario_bloques WHERE tipo = ''base'')' INTO hay;
        IF hay THEN
          RAISE EXCEPTION 'Hay un inventario base: no se revierte la migración' USING ERRCODE = '55000';
        END IF;
        EXECUTE 'ALTER TABLE inventario_bloques FORCE ROW LEVEL SECURITY';
      END IF;
    END $$`);
    for (const c of ['inventario_bloques_tipo_ck', 'inventario_bloques_rellenados_ck', 'inventario_bloques_pasados_ck', 'inventario_bloques_generados_ck']) await q.query(`ALTER TABLE inventario_bloques DROP CONSTRAINT IF EXISTS ${c}`);
    await q.query('ALTER TABLE inventario_bloques DROP COLUMN IF EXISTS tipo, DROP COLUMN IF EXISTS rellenados, DROP COLUMN IF EXISTS pasados, DROP COLUMN IF EXISTS generados');
    await regla(q, 'inventario_bloques', 'inventario_bloques_rango_ck', `${RANGO} AND ultimo::int - primero::int BETWEEN 0 AND 999`);
    await regla(q, 'inventario_tags', 'inventario_tags_origen_ck', "origen IN ('existente', 'importacion', 'bloque') AND (origen = 'bloque') = (bloque_id IS NOT NULL)");
  }
}
