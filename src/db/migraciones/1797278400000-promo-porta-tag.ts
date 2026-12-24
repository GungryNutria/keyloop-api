import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Spec 033 (promo «Porta TAG gratis»). Escrita a mano. Solo amplía el CHECK `promos_tipo_ck` de `1797277500000-promos`: la promo nueva
 * es otra fila de `promos` (`tipo = 'porta_tag_gratis'`), sin columnas ni tablas nuevas, y su RLS, GRANT y políticas son las de la tabla.
 * - up: vuelve a crear `promos_tipo_ck` con `('mes_regalo', 'porta_tag_gratis')`. No inserta filas: sin fila = apagada (R5); la promo
 *   arranca apagada en todas las privadas.
 * - down: el dueño no ve las filas de `promos` con FORCE (no tiene política), así que antes de borrar `porta_tag_gratis` y volver al
 *   CHECK anterior se quita FORCE y se restituye al final (como `1797277500000-promos`). La bitácora es de solo inserción: sus entradas
 *   `promo` con ese tipo se quedan.
 * `copiar_configuracion` no cambia: no copia promos (spec 024, Q6).
 * El número (1797278400000) deja libre el 1797278300000 de la spec 031: TypeORM ejecuta toda migración que falte en `migrations`, aunque
 * su número sea menor que el de la última aplicada (su comprobación de orden está comentada en 0.3.x), así que la 031 puede llegar
 * después a una base que ya corrió esta (`test/migracion-promo-porta-tag.e2e-spec.ts` lo prueba).
 */
export class PromoPortaTag1797278400000 implements MigrationInterface {
  name = 'PromoPortaTag1797278400000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query('ALTER TABLE promos DROP CONSTRAINT promos_tipo_ck');
    await q.query("ALTER TABLE promos ADD CONSTRAINT promos_tipo_ck CHECK (tipo IN ('mes_regalo', 'porta_tag_gratis'))");
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query('ALTER TABLE promos NO FORCE ROW LEVEL SECURITY');
    await q.query("DELETE FROM promos WHERE tipo = 'porta_tag_gratis'");
    await q.query('ALTER TABLE promos FORCE ROW LEVEL SECURITY');
    await q.query('ALTER TABLE promos DROP CONSTRAINT promos_tipo_ck');
    await q.query("ALTER TABLE promos ADD CONSTRAINT promos_tipo_ck CHECK (tipo IN ('mes_regalo'))");
  }
}
