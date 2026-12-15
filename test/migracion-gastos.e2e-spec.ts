import { Client } from 'pg';
import type { QueryRunner } from 'typeorm';
import { Gastos1797275300000 } from '../src/db/migraciones/1797275300000-gastos';
import { escenarioHttp } from './arnes';

/**
 * Spec 010, AC-1: `down`/`up` de la migración de gastos; `down` se niega si ya hay gastos. Corre como el dueño (`keyloop_owner`,
 * sin BYPASSRLS), igual que las migraciones reales: con FORCE el dueño no ve filas, así que sin el `NO FORCE` del `down` la
 * comprobación de "hay gastos" pasaría y la tabla se borraría. El superusuario (`db`) solo se usa para contar después.
 */
describe('migración gastos (spec 010)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  let owner: Client;
  const qr = () => ({ query: (sql: string) => owner.query(sql) }) as unknown as QueryRunner;
  const existe = async (): Promise<boolean> => (await owner.query("SELECT to_regclass('public.gastos') IS NOT NULL AS x")).rows[0].x;
  beforeAll(async () => {
    e = await escenarioHttp(['caja.norte']);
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

  it('AC-1: sin gastos, down quita la tabla, la columna y el tipo; up los regresa con RLS, políticas y GRANT sin DELETE', async () => {
    const migracion = new Gastos1797275300000();
    await owner.query('BEGIN');
    try {
      await migracion.down(qr());
      expect(await existe()).toBe(false);
      expect((await owner.query("SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name = 'solicitudes' AND column_name = 'gasto_id'")).rows[0].n).toBe(0);
      await migracion.up(qr());
      expect(await existe()).toBe(true);
      const politicas = (await owner.query("SELECT policyname FROM pg_policies WHERE tablename = 'gastos' ORDER BY policyname")).rows.map((x) => x.policyname);
      expect(politicas).toEqual(['aislamiento', 'residente_delete', 'residente_insert', 'residente_select', 'residente_update']);
      expect((await owner.query("SELECT has_table_privilege('keyloop_app', 'gastos', 'DELETE') AS d")).rows[0].d).toBe(false);
    } finally {
      await owner.query('ROLLBACK');
    }
  });

  it('AC-1: con un gasto registrado, down falla y no borra nada', async () => {
    const r = await e.api('caja.norte').post('/api/v1/gastos').set('Idempotency-Key', 'mig-010').send({ montoCentavos: 100, concepto: 'Prueba' });
    expect(r.status).toBe(201);
    await owner.query('BEGIN');
    try {
      await expect(new Gastos1797275300000().down(qr())).rejects.toMatchObject({ code: '55000' });
    } finally {
      await owner.query('ROLLBACK');
    }
    // El dueño, con FORCE, no vería la fila: cuenta el superusuario.
    expect((await db.query('SELECT count(*)::int AS n FROM gastos')).rows[0].n).toBe(1);
    expect(await existe()).toBe(true);
  });
});
