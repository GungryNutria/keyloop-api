import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Métodos de pago por promo (decisión del Chief, 2026-12-29; specs 024 y 033). Escrita a mano. No destructiva: solo agrega una columna.
 * - up: `promos.metodos text[] NOT NULL` con los métodos de caja con los que aplica la promo (`efectivo`, `tarjeta`, `transferencia`;
 *   `en_linea` nunca lleva promo). Se agrega con DEFAULT de los tres (llena las filas existentes) y luego el `mes_regalo` queda con
 *   efectivo y transferencia: con tarjeta la anualidad cobra los 12 meses. `porta_tag_gratis` se queda con los tres (no cambia).
 *   Después se quita el DEFAULT (el de los tres solo sirve para llenar las filas existentes): un INSERT sin la columna falla con
 *   23502 en vez de crear un `mes_regalo` con tarjeta; la app siempre la manda (`METODOS_PROMO_OMISION`).
 *   CHECK `promos_metodos_ck`: al menos uno y solo de caja (los repetidos los rechaza la API). RLS, GRANT y políticas son los de la
 *   tabla: `GRANT UPDATE` es de toda la tabla, así que cubre la columna nueva.
 * - down: borra el CHECK y la columna. La bitácora es de solo inserción: sus entradas con `metodos` se quedan.
 * Sin bitácora de autor `migracion`: el cambio del mes de regalo lo aplica la regla (antes vivía fijo en el código), no un administrador.
 */
export class PromoMetodos1797280450000 implements MigrationInterface {
  name = 'PromoMetodos1797280450000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query("ALTER TABLE promos ADD COLUMN metodos text[] NOT NULL DEFAULT '{efectivo,tarjeta,transferencia}'");
    await q.query(
      "ALTER TABLE promos ADD CONSTRAINT promos_metodos_ck CHECK (cardinality(metodos) >= 1 AND metodos <@ ARRAY['efectivo', 'tarjeta', 'transferencia']::text[])",
    );
    // El dueño no ve las filas con FORCE (no tiene política): sin el NO FORCE el UPDATE no tocaría ninguna.
    await q.query('ALTER TABLE promos NO FORCE ROW LEVEL SECURITY');
    await q.query("UPDATE promos SET metodos = '{efectivo,transferencia}' WHERE tipo = 'mes_regalo'");
    await q.query('ALTER TABLE promos FORCE ROW LEVEL SECURITY');
    // Sin DEFAULT: nunca nace un `mes_regalo` con tarjeta por omisión; todo INSERT manda `METODOS_PROMO_OMISION[tipo]`.
    await q.query('ALTER TABLE promos ALTER COLUMN metodos DROP DEFAULT');
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query('ALTER TABLE promos DROP CONSTRAINT promos_metodos_ck');
    await q.query('ALTER TABLE promos DROP COLUMN metodos');
  }
}
