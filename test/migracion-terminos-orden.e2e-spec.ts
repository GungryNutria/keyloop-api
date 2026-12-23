import { Client } from 'pg';
import type { QueryRunner } from 'typeorm';
import { CicloUnico1797278200000 } from '../src/db/migraciones/1797278200000-ciclo-unico';
import { AccesoSinCodigo1797278300000 } from '../src/db/migraciones/1797278300000-acceso-sin-codigo';
import { PromoPortaTag1797278400000 } from '../src/db/migraciones/1797278400000-promo-porta-tag';
import { TerminosAceptaciones1797277700000 } from '../src/db/migraciones/1797277700000-terminos-aceptaciones';
import { baseAislada, crearDs } from './arnes';

/**
 * Spec 025, T-5: `1797277700000-terminos-aceptaciones` es anterior a migraciones que producción ya aplicó (`1797278200000-ciclo-unico` y
 * las de la 026/027/028) y, desde la 031 y la 033, a `1797278300000-acceso-sin-codigo` y `1797278400000-promo-porta-tag`, ya aplicadas en desarrollo. El orden real de producción es ese: la 77700 se aplica DESPUÉS de la 78200. TypeORM 0.3.31 no exige que una
 * migración pendiente sea más nueva que la última ejecutada (lo valida solo por nombre; el chequeo de timestamp está comentado en
 * `MigrationExecutor`): esta prueba lo deja como evidencia reproducible y falla si una versión nueva lo vuelve a exigir.
 */
const TRAS_78200 = ['AccesoSinCodigo1797278300000', 'CicloUnico1797278200000', 'PromoPortaTag1797278400000'];

describe('migración de los términos aplicada después de ciclo-unico (orden real de producción)', () => {
  let base: Awaited<ReturnType<typeof baseAislada>>;
  let db: Client;
  let owner: Client;
  const qr = () => ({ query: (sql: string, params?: unknown[]) => owner.query(sql, params).then((r) => r.rows) }) as unknown as QueryRunner;
  const existe = async () => (await db.query("SELECT to_regclass('public.terminos_aceptaciones') IS NOT NULL AS e")).rows[0].e as boolean;
  const ejecutadas = async () => (await db.query("SELECT name FROM migrations WHERE name IN ('TerminosAceptaciones1797277700000', 'CicloUnico1797278200000', 'AccesoSinCodigo1797278300000', 'PromoPortaTag1797278400000') ORDER BY name")).rows.map((r: { name: string }) => r.name);

  beforeAll(async () => {
    base = await baseAislada();
    db = new Client({ connectionString: base.urlAdmin });
    await db.connect();
    owner = new Client({ connectionString: base.urlOwner });
    await owner.connect();
  });
  afterAll(async () => {
    await owner?.end();
    await db?.end();
    await base?.destruir();
  });

  it('con CicloUnico ya ejecutada, runMigrations aplica solo la de los términos (la última ejecutada es más nueva)', async () => {
    // Estado de producción antes del #104: todo hasta 78200 aplicado y la de los términos sin aplicar.
    await new TerminosAceptaciones1797277700000().down(qr());
    await db.query("DELETE FROM migrations WHERE name = 'TerminosAceptaciones1797277700000'");
    expect([await existe(), await ejecutadas()]).toEqual([false, TRAS_78200]);

    const ds = crearDs(base.urlOwner, 1);
    Object.assign(ds.options, { migrations: [TerminosAceptaciones1797277700000, CicloUnico1797278200000] });
    await ds.initialize();
    try {
      const aplicadas = await ds.runMigrations({ transaction: 'each' });
      expect(aplicadas.map((m) => m.name)).toEqual(['TerminosAceptaciones1797277700000']);
    } finally {
      await ds.destroy();
    }
    expect([await existe(), await ejecutadas()]).toEqual([true, [...TRAS_78200, 'TerminosAceptaciones1797277700000'].sort()]);
    // Y la tabla quedó como en una instalación nueva: solo `keyloop_acceso` la lee por las funciones `residente_*`.
    const [{ n }] = (await db.query("SELECT count(*)::int AS n FROM pg_proc WHERE proname IN ('residente_aceptar_terminos', 'residente_terminos_aceptado')")).rows;
    expect(n).toBe(2);
  });

  it('con también AccesoSinCodigo (031, 1797278300000) y PromoPortaTag (033, 1797278400000) ya ejecutadas, aplica solo la de los términos y deja intactas las funciones de la 031', async () => {
    // Estado de desarrollo antes del #104: la 031 y la 033 aplicadas, los términos (1797277700000) sin aplicar.
    await new TerminosAceptaciones1797277700000().down(qr());
    await db.query("DELETE FROM migrations WHERE name = 'TerminosAceptaciones1797277700000'");
    const funciones031 = async () => (await db.query("SELECT proname, md5(prosrc) AS h FROM pg_proc WHERE proname IN ('residente_crear_cuenta', 'residente_restablecer', 'residente_cambiar_contrasena', 'residente_cuenta_portal', 'residente_eliminar_cuenta') ORDER BY proname")).rows;
    const antes = await funciones031();
    expect(antes).toHaveLength(5);
    expect([await existe(), await ejecutadas()]).toEqual([false, TRAS_78200]);

    const ds = crearDs(base.urlOwner, 1);
    Object.assign(ds.options, { migrations: [TerminosAceptaciones1797277700000, CicloUnico1797278200000, AccesoSinCodigo1797278300000, PromoPortaTag1797278400000] });
    await ds.initialize();
    try {
      const aplicadas = await ds.runMigrations({ transaction: 'each' });
      expect(aplicadas.map((m) => m.name)).toEqual(['TerminosAceptaciones1797277700000']);
    } finally {
      await ds.destroy();
    }
    expect([await existe(), await ejecutadas()]).toEqual([true, [...TRAS_78200, 'TerminosAceptaciones1797277700000'].sort()]);
    // Los términos no pisan ninguna función de la 031 (el borrado de cuenta sigue siendo el de la 031, que conserva la evidencia)
    expect(await funciones031()).toEqual(antes);
  });
});
