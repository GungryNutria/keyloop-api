import { Client } from 'pg';
import type { QueryRunner } from 'typeorm';
import { AsignacionActual1797279100000 } from '../src/db/migraciones/1797279100000-asignacion-actual';
import { escenarioHttp } from './arnes';

/** Spec 041, I1: `tags.asignacion_actual`, el único parcial por número y el CHECK; `down` se niega si un número ya se reasignó. Corre con el dueño. */
describe('migración asignación actual del TAG (spec 041)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let owner: Client;
  let db: Client;
  const qr = () => ({ query: (sql: string, params?: unknown[]) => owner.query(sql, params) }) as unknown as QueryRunner;
  const migracion = new AsignacionActual1797279100000();
  const esquema = async () => ({
    columna: (await db.query("SELECT is_nullable AS n, column_default AS d FROM information_schema.columns WHERE table_name = 'tags' AND column_name = 'asignacion_actual'")).rows,
    check: (await db.query("SELECT 1 FROM pg_constraint WHERE conname = 'tags_asignacion_actual_ck'")).rowCount,
    indice: (await db.query("SELECT indexdef AS d FROM pg_indexes WHERE indexname = 'tags_numero_uq'")).rows[0].d as string,
    rls: (await db.query("SELECT relforcerowsecurity AS f FROM pg_class WHERE relname = 'tags'")).rows[0].f as boolean,
  });
  const copia = (actual: boolean, estado: string) =>
    db.query('INSERT INTO tags (empresa_id, privada_id, numero, titular_id, estado_admin, asignacion_actual) SELECT empresa_id, privada_id, numero, titular_id, $2, $3 FROM tags WHERE id = $1', [e.ids.tags['norte:10000003'], estado, actual])
      .then(() => null, (x: { code: string; constraint: string }) => [x.code, x.constraint]);

  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo']);
    owner = new Client({ connectionString: e.base.urlOwner });
    db = new Client({ connectionString: e.base.urlAdmin });
    await owner.connect();
    await db.connect();
  });
  afterAll(async () => {
    await owner.end();
    await db.end();
    await e.cerrar();
  });

  it('lo existente queda como actual; un número tiene una sola fila actual y una no actual está cancelada', async () => {
    expect((await db.query('SELECT count(*)::int AS n FROM tags WHERE NOT asignacion_actual')).rows[0].n).toBe(0);
    expect(await copia(true, 'cancelado')).toEqual(['23505', 'tags_numero_uq']);
    expect(await copia(false, 'activo')).toEqual(['23514', 'tags_asignacion_actual_ck']);
  });

  it('up es idempotente; down regresa el único total y up lo vuelve a dejar igual, sin perder TAGs', async () => {
    const antes = await esquema();
    expect([antes.columna, antes.check, antes.indice.includes('WHERE asignacion_actual'), antes.rls]).toEqual([[{ n: 'NO', d: 'true' }], 1, true, true]);
    await migracion.up(qr());
    expect(await esquema()).toEqual(antes);
    const n = async () => (await db.query('SELECT count(*)::int AS n FROM tags')).rows[0].n as number;
    const tags = await n();
    await migracion.down(qr());
    const sin = await esquema();
    expect([sin.columna, sin.check, sin.indice.includes('WHERE'), sin.rls]).toEqual([[], 0, false, true]);
    await migracion.down(qr());
    await migracion.up(qr());
    expect([await esquema(), await n()]).toEqual([antes, tags]);
  });

  it('down se niega con 55000 si ya hay un número reasignado y no cambia nada', async () => {
    expect(await copia(false, 'cancelado')).toBeNull();
    const antes = await esquema();
    await expect(migracion.down(qr())).rejects.toMatchObject({ code: '55000' });
    expect(await esquema()).toEqual(antes);
  });
});
