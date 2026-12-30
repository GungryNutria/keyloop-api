import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';
import type { MigrationInterface, QueryRunner } from 'typeorm';
import { CajaInicial1797281300000 } from '../src/db/migraciones/1797281300000-caja-inicial';
import { crearDs } from './arnes';
import { prepararCorreccion } from './escenarios/correccion';

/** SCRUM-82, AC-6: `down`/`up` como el dueño; los cortes que ya existen no cambian ni reciben fila, y `down` se niega si hay una caja configurada. */
const V = '/api/v1';

describe('migración caja inicial (SCRUM-82)', () => {
  let x: Awaited<ReturnType<typeof prepararCorreccion>>;
  let owner: Client;
  const migracion = new CajaInicial1797281300000();
  const correr = async (sentido: 'up' | 'down') => {
    await owner.query('BEGIN');
    try {
      await migracion[sentido]({ query: (sql: string) => owner.query(sql) } as unknown as QueryRunner);
      await owner.query('COMMIT');
    } catch (y) {
      await owner.query('ROLLBACK');
      throw y;
    }
  };
  const esquema = async () => (await x.db.query(
    `SELECT conname AS n, pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conrelid = to_regclass('cajas_iniciales')
     UNION ALL SELECT policyname, cmd || permissive || coalesce(qual, '') || coalesce(with_check, '') FROM pg_policies WHERE tablename = 'cajas_iniciales'
     UNION ALL SELECT tgname, tgenabled::text FROM pg_trigger WHERE tgrelid = to_regclass('cajas_iniciales') AND NOT tgisinternal
     UNION ALL SELECT proname, '' FROM pg_proc WHERE proname = 'cajas_iniciales_abierta'
     UNION ALL SELECT relname, relforcerowsecurity::text FROM pg_class WHERE relname = 'cajas_iniciales' ORDER BY 1, 2`,
  )).rows;
  const cajas = async () => (await x.db.query('SELECT count(*)::int AS n FROM cajas_iniciales')).rows[0].n as number;
  const pantallas = async () => Promise.all(['cierres/dia?fecha=2026-12-01', 'cierres/dia?fecha=2026-12-05', 'reportes/cierre?fecha=2026-12-01', 'reportes/mes?mes=2026-12'].map(async (r) => (await x.e.api('admin.demo').get(`${V}/${r}`)).body));

  beforeAll(async () => {
    x = await prepararCorreccion();
    owner = new Client({ connectionString: x.e.base.urlOwner });
    await owner.connect();
  });
  afterAll(async () => {
    await owner.end();
    await x.cerrarTodo();
  });

  it('con una caja configurada, down falla con 55000 y no toca nada', async () => {
    const antes = [await esquema(), await cajas()];
    expect(antes[1]).toBe(2); // las de la semilla
    await expect(correr('down')).rejects.toMatchObject({ code: '55000' });
    expect([await esquema(), await cajas()]).toEqual(antes);
  });

  it('ida y vuelta con cortes: las pantallas y el esquema quedan iguales, sin fila; repetir up no cambia nada', async () => {
    await x.ticket('2026-12-01', 30_000);
    await x.cierra('2026-12-01', 80_000, 0, 50_000);
    await x.db.query('DELETE FROM cajas_iniciales');
    const antes = [await pantallas(), await esquema()];
    await correr('down');
    expect(await esquema()).toEqual([]);
    for (let i = 0; i < 2; i++) {
      await correr('up');
      expect([await pantallas(), await esquema(), await cajas()]).toEqual([...antes, 0]);
    }
    expect((await x.db.query("SELECT has_table_privilege('keyloop_app', 'cajas_iniciales', 'DELETE') AS borra, has_table_privilege('keyloop_app', 'cajas_iniciales', 'UPDATE') AS cambia")).rows[0]).toEqual({ borra: false, cambia: true });
  });

  it('sobre una base que ya tiene las migraciones siguientes corre solo ella y queda como una instalación nueva', async () => {
    const DIR = join(__dirname, '../src/db/migraciones');
    const todas = await Promise.all(readdirSync(DIR).sort().map(async (a) => Object.values((await import(join(DIR, a))) as Record<string, new () => MigrationInterface>)[0]));
    const nombre = `keyloop_o_${Math.random().toString(16).slice(2, 10)}`;
    const admin = new Client({ connectionString: process.env.TEST_PG_ADMIN_URL_USADA });
    await admin.connect();
    const migrar = async (migrations: typeof todas) => {
      const ds = crearDs(x.e.base.urlOwner.replace(/[^/]+$/, nombre), 1);
      Object.assign(ds.options, { migrations });
      await ds.initialize();
      try {
        return (await ds.runMigrations({ transaction: 'each' })).map((m) => m.name);
      } finally {
        await ds.destroy();
      }
    };
    const foto = async (url: string) => {
      const c = new Client({ connectionString: url });
      await c.connect();
      try {
        return (await c.query(
          `SELECT table_name || '.' || column_name || ' ' || data_type || ' ' || is_nullable || ' ' || coalesce(column_default, '') AS x FROM information_schema.columns WHERE table_schema = 'public'
           UNION ALL SELECT conrelid::regclass || ' ' || conname || ' ' || pg_get_constraintdef(oid) FROM pg_constraint WHERE connamespace = 'public'::regnamespace AND conrelid <> 0
           UNION ALL SELECT indexdef FROM pg_indexes WHERE schemaname = 'public'
           UNION ALL SELECT tablename || ' ' || policyname || ' ' || permissive || ' ' || cmd || ' ' || coalesce(qual, '') || ' ' || coalesce(with_check, '') FROM pg_policies WHERE schemaname = 'public'
           UNION ALL SELECT relname || ' ' || relforcerowsecurity || ' ' || coalesce(relacl::text, '') FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r'
           UNION ALL SELECT pg_get_triggerdef(oid) FROM pg_trigger WHERE NOT tgisinternal
           UNION ALL SELECT oid::regprocedure || ' ' || md5(prosrc) || ' ' || prosecdef FROM pg_proc WHERE pronamespace = 'public'::regnamespace ORDER BY 1`,
        )).rows.map((r) => r.x as string);
      } finally {
        await c.end();
      }
    };
    try {
      await admin.query(`CREATE DATABASE ${nombre} OWNER keyloop_owner`);
      const antes = await migrar(todas.filter((m) => m !== CajaInicial1797281300000));
      expect(antes).toContain('ConsentimientosWhatsapp1797281600000');
      expect(await migrar(todas)).toEqual(['CajaInicial1797281300000']);
      expect(await foto(x.e.base.urlAdmin.replace(/[^/]+$/, nombre))).toEqual(await foto(x.e.base.urlAdmin));
      expect(await migrar(todas)).toEqual([]);
    } finally {
      await admin.query(`DROP DATABASE IF EXISTS ${nombre} WITH (FORCE)`);
      await admin.end();
    }
  }, 120_000);
});
