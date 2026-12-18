import { Client } from 'pg';
import type { QueryRunner } from 'typeorm';
import { Suspender1797275900000 } from '../src/db/migraciones/1797275900000-suspender';
import { escenarioHttp } from './arnes';

/** Spec 019: la migración suspender es idempotente y su `down` es simétrico (up → down → up). No toca datos. */
describe('migración suspender (spec 019)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  const qr = () => ({ query: (sql: string, params?: unknown[]) => db.query(sql, params) }) as unknown as QueryRunner;
  const migracion = new Suspender1797275900000();
  const columnas = async () =>
    (await db.query("SELECT table_name || '.' || column_name AS c FROM information_schema.columns WHERE (table_name, column_name) IN (('tags', 'suspendido_desde'), ('unidades', 'suspendida_desde'), ('tags', 'reanudado_periodo'), ('unidades', 'reanudada_periodo')) ORDER BY 1")).rows.map((f: { c: string }) => f.c);
  const funcion = async () => Number((await db.query("SELECT count(*) AS n FROM pg_proc WHERE proname IN ('suspendido_vigente', 'reanudado_vigente')")).rows[0].n);
  const COLUMNAS = ['tags.reanudado_periodo', 'tags.suspendido_desde', 'unidades.reanudada_periodo', 'unidades.suspendida_desde'];
  const pagados = async () => (await db.query('SELECT id, pagado_hasta::text AS p FROM tags ORDER BY id')).rows;

  beforeAll(async () => {
    e = await escenarioHttp([]);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  it('up deja columnas, CHECK de día 1 y función; up otra vez no falla', async () => {
    expect(await columnas()).toEqual(COLUMNAS);
    expect(await funcion()).toBe(2);
    await migracion.up(qr());
    expect(await columnas()).toEqual(COLUMNAS);
    await expect(db.query("UPDATE tags SET suspendido_desde = '2026-12-15' WHERE id = $1", [e.ids.tags['norte:10000001']])).rejects.toThrow(/tags_suspendido_desde_ck/);
    await expect(db.query("UPDATE unidades SET suspendida_desde = '2026-12-15' WHERE clave = 'UNO-A-101'")).rejects.toThrow(/unidades_suspendida_desde_ck/);
    await expect(db.query("UPDATE tags SET reanudado_periodo = '2026-12-15' WHERE id = $1", [e.ids.tags['norte:10000001']])).rejects.toThrow(/tags_reanudado_periodo_ck/);
    await expect(db.query("UPDATE unidades SET reanudada_periodo = '2026-12-15' WHERE clave = 'UNO-A-101'")).rejects.toThrow(/unidades_reanudada_periodo_ck/);
  });

  it('down quita todo sin tocar datos y up lo vuelve a dejar', async () => {
    const antes = await pagados();
    await migracion.down(qr());
    expect(await columnas()).toEqual([]);
    expect(await funcion()).toBe(0);
    await migracion.down(qr()); // idempotente
    await migracion.up(qr());
    expect(await columnas()).toEqual(COLUMNAS);
    expect(await funcion()).toBe(2);
    expect(await pagados()).toEqual(antes);
    const r = await db.query("SELECT has_function_privilege('keyloop_app', 'suspendido_vigente(date, date, integer)', 'EXECUTE') AND has_function_privilege('keyloop_app', 'reanudado_vigente(date, date, date, integer)', 'EXECUTE') AS x");
    expect(r.rows[0].x).toBe(true);
  });
});
