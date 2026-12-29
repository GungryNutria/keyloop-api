import { Client } from 'pg';
import type { QueryRunner } from 'typeorm';
import { AccesoSinCodigo1797278300000 } from '../src/db/migraciones/1797278300000-acceso-sin-codigo';
import { PromoPortaTag1797278400000 } from '../src/db/migraciones/1797278400000-promo-porta-tag';
import { crearDs, escenarioHttp } from './arnes';

/**
 * Spec 033: migración `1797278400000-promo-porta-tag` (solo amplía `promos_tipo_ck`). `up` y `down` corren como el dueño
 * (`keyloop_owner`, sin BYPASSRLS), igual que las migraciones reales: con FORCE el dueño no ve las filas de `promos`, así que sin el
 * `NO FORCE` del `down` el DELETE no vería la fila presente y volver al CHECK anterior fallaría con 23514. El superusuario (`db`) solo
 * siembra y lee (patrón de `migracion-promos` y `migracion-gastos`).
 */
const V = '/api/v1';

describe('migración promo-porta-tag (spec 033)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  let owner: Client;
  const qr = () => ({ query: (sql: string, params?: unknown[]) => owner.query(sql, params) }) as unknown as QueryRunner;
  const migracion = new PromoPortaTag1797278400000();
  const filas = async () => (await db.query('SELECT tipo, activa, inicio::text AS inicio, fin::text AS fin FROM promos WHERE privada_id = $1 ORDER BY tipo', [e.ids.privadas.norte])).rows;
  const insertar = (tipo: string, activa = true) =>
    db.query("INSERT INTO promos (empresa_id, privada_id, tipo, activa, metodos) SELECT empresa_id, id, $2, $3, '{efectivo,tarjeta,transferencia}' FROM privadas WHERE id = $1", [e.ids.privadas.norte, tipo, activa]);
  const forzada = async () => (await db.query("SELECT relforcerowsecurity AS f FROM pg_class WHERE relname = 'promos'")).rows[0].f as boolean;

  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    owner = new Client({ connectionString: e.base.urlOwner });
    await owner.connect();
  });
  afterAll(async () => {
    await owner.end();
    await db.end();
    await e.cerrar();
  });

  it('AC-14: up no inserta filas (la promo arranca apagada en toda privada) y el CHECK acepta el tipo nuevo y rechaza otros', async () => {
    expect(await filas()).toEqual([]);
    expect((await e.api('admin.demo').get(`${V}/promos`)).body.promos.map((p: { tipo: string; activa: boolean }) => [p.tipo, p.activa])).toEqual([['mes_regalo', false], ['porta_tag_gratis', false]]);
    await expect(insertar('dos_por_uno')).rejects.toMatchObject({ code: '23514', constraint: 'promos_tipo_ck' });
    await insertar('porta_tag_gratis');
    await expect(insertar('porta_tag_gratis')).rejects.toMatchObject({ code: '23505', constraint: 'promos_privada_tipo_uq' });
    await db.query("DELETE FROM promos WHERE tipo = 'porta_tag_gratis'");
  });

  it('AC-14: down como dueño con una fila porta_tag_gratis presente la borra, deja mes_regalo, vuelve el CHECK anterior y restituye FORCE; up otra vez', async () => {
    await insertar('mes_regalo');
    await insertar('porta_tag_gratis');
    const antes = await filas();
    expect(antes.map((f) => f.tipo)).toEqual(['mes_regalo', 'porta_tag_gratis']);
    // El dueño con FORCE no ve filas: esa es la razón del NO FORCE del down (sin él, el CHECK anterior fallaría con la fila presente).
    expect((await owner.query('SELECT 1 FROM promos')).rowCount).toBe(0);

    await migracion.down(qr());
    expect(await filas()).toEqual([antes[0]]);
    expect(await forzada()).toBe(true);
    await expect(insertar('porta_tag_gratis')).rejects.toMatchObject({ code: '23514', constraint: 'promos_tipo_ck' });
    expect((await e.api('admin.demo').get(`${V}/promos`)).body.promos[0]).toMatchObject({ tipo: 'mes_regalo', activa: true });

    await migracion.up(qr());
    expect(await filas()).toEqual([antes[0]]); // up no inventa filas
    expect(await forzada()).toBe(true);
    await insertar('porta_tag_gratis', false);
    expect((await e.api('admin.demo').get(`${V}/promos`)).body.promos.map((p: { tipo: string; activa: boolean }) => [p.tipo, p.activa])).toEqual([['mes_regalo', true], ['porta_tag_gratis', false]]);
  });

  it('down y up conservan la política y el GRANT de la tabla: la app sigue sin DELETE y el residente no ve promos', async () => {
    await migracion.down(qr());
    await migracion.up(qr());
    expect((await db.query("SELECT has_table_privilege('keyloop_app', 'promos', 'DELETE') AS d, has_table_privilege('keyloop_app', 'promos', 'UPDATE') AS u")).rows[0]).toEqual({ d: false, u: true });
    expect((await db.query("SELECT count(*)::int AS n FROM pg_policies WHERE tablename = 'promos'")).rows[0].n).toBe(5);
    expect((await e.api('admin.demo').put(`${V}/promos/porta_tag_gratis`, { activa: true })).body).toMatchObject({ tipo: 'porta_tag_gratis', activa: true });
  });

  it('la 031 (1797278300000, de número menor) llega después de la 033: se deja la base como si la 033 la hubiera corrido primero y TypeORM aplica la que falta', async () => {
    const ultima = async () => Number((await db.query('SELECT max(timestamp) AS t FROM migrations')).rows[0].t);
    const funciones = async () => (await db.query("SELECT count(*)::int AS n FROM pg_proc WHERE proname = 'residente_restablecer'")).rows[0].n as number;
    const registrada = async (nombre: string) => (await db.query('SELECT 1 FROM migrations WHERE name = $1', [nombre])).rowCount === 1;
    // Estado de una base de producción que corrió la 033 antes que la 031: la 031 revertida y fuera de `migrations`.
    // Como el runner de TypeORM: la migración en su transacción (`SET LOCAL ROLE`), con el dueño.
    await owner.query('BEGIN');
    try {
      await new AccesoSinCodigo1797278300000().down(qr());
      await owner.query('COMMIT');
    } catch (x) {
      await owner.query('ROLLBACK');
      throw x;
    }
    await db.query("DELETE FROM migrations WHERE name = 'AccesoSinCodigo1797278300000'");
    expect([await funciones(), await registrada('AccesoSinCodigo1797278300000'), await registrada('PromoPortaTag1797278400000')]).toEqual([0, false, true]);
    const ultimaAntes = await ultima();
    // Spec 035: hay migraciones posteriores a la 033 (1797278500000, 1797278600000); lo que importa es que la 031 no mueva la última.
    expect(ultimaAntes).toBeGreaterThanOrEqual(1797278400000);
    const antes = await filas();

    const ds = crearDs(e.base.urlOwner, 1);
    Object.assign(ds.options, { migrations: [AccesoSinCodigo1797278300000, PromoPortaTag1797278400000] });
    await ds.initialize();
    try {
      const aplicadas = await ds.runMigrations({ transaction: 'each' });
      expect(aplicadas.map((m) => m.name)).toEqual(['AccesoSinCodigo1797278300000']);
    } finally {
      await ds.destroy();
    }
    expect([await funciones(), await registrada('AccesoSinCodigo1797278300000')]).toEqual([1, true]);
    expect(await ultima()).toBe(ultimaAntes); // la de número menor no mueve la última
    expect(await filas()).toEqual(antes);
    // Y la 033 sigue en pie: su CHECK acepta el tipo nuevo y rechaza otros.
    await expect(insertar('dos_por_uno')).rejects.toMatchObject({ code: '23514', constraint: 'promos_tipo_ck' });
  });
});
