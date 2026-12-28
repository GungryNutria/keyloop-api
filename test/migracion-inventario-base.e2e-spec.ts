import { Client } from 'pg';
import type { QueryRunner } from 'typeorm';
import { InventarioBase1797279900000 } from '../src/db/migraciones/1797279900000-inventario-base';
import { escenarioHttp } from './arnes';

/** Spec 049: dos columnas y dos reglas más amplias; no cambia ninguna fila, se puede repetir y `down` se niega con un inventario base. Corre con el dueño. */
describe('migración inventario base (spec 049)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let owner: Client;
  let db: Client;
  const qr = () => ({ query: (sql: string, params?: unknown[]) => owner.query(sql, params) }) as unknown as QueryRunner;
  const migracion = new InventarioBase1797279900000();
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo']);
    [owner, db] = [new Client({ connectionString: e.base.urlOwner }), new Client({ connectionString: e.base.urlAdmin })];
    await owner.connect();
    await db.connect();
  });
  afterAll(async () => {
    await owner.end();
    await db.end();
    await e.cerrar();
  });

  const datos = async () => (await db.query("SELECT (SELECT md5(string_agg(to_jsonb(i)::text, '|' ORDER BY id)) FROM inventario_tags i) AS tags, (SELECT md5(string_agg((to_jsonb(b) - 'tipo' - 'rellenados' - 'pasados' - 'generados')::text, '|' ORDER BY id)) FROM inventario_bloques b) AS bloques")).rows[0];
  const reglas = async () => Object.fromEntries((await db.query("SELECT conname, pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conrelid IN ('inventario_bloques'::regclass, 'inventario_tags'::regclass) AND contype = 'c' ORDER BY 1")).rows.map((r) => [r.conname, r.d]));
  const seguras = async () => (await db.query("SELECT relname, relrowsecurity AND relforcerowsecurity AS ok FROM pg_class WHERE relname IN ('inventario_bloques', 'inventario_tags') ORDER BY 1")).rows.map((r) => r.ok);
  const bloque = (columnas: string, valores: string) =>
    db.query(`INSERT INTO inventario_bloques (empresa_id, privada_id, idempotency_key, ${columnas}) SELECT empresa_id, id, gen_random_uuid()::text, ${valores} FROM privadas WHERE id = $1 RETURNING *`, [e.ids.privadas.norte])
      .then(({ rows: [{ tipo, rellenados, pasados, generados }] }) => ({ tipo, rellenados, pasados, generados }), (x: { constraint: string }) => x.constraint);

  it('down y up se pueden repetir, las filas quedan idénticas y las reglas y la RLS, como estaban', async () => {
    const [antes, con] = [await datos(), await reglas()];
    await migracion.down(qr());
    await migracion.down(qr());
    expect([await datos(), await seguras()]).toEqual([antes, [true, true]]);
    expect((await reglas()).inventario_bloques_rango_ck).toContain('999');
    expect(await bloque('primero, ultimo, agregados', "'70000001', '70001001', 0")).toBe('inventario_bloques_rango_ck');
    await migracion.up(qr());
    await migracion.up(qr());
    expect([await datos(), await reglas(), await seguras()]).toEqual([antes, con, [true, true]]);
  });

  it('un bloque como los guarda la versión anterior toma su tipo por omisión y sigue con su tope; solo el de tipo base no lo tiene', async () => {
    expect(await bloque('primero, ultimo, agregados', "'70000001', '70001000', 1000")).toEqual({ tipo: 'bloque', rellenados: 0, pasados: 0, generados: 0 });
    expect(await bloque('primero, ultimo, agregados', "'70000001', '70001001', 0")).toBe('inventario_bloques_rango_ck');
    expect(await bloque('primero, ultimo, agregados, tipo', "'70000001', '80000001', 5000, 'base'")).toEqual({ tipo: 'base', rellenados: 0, pasados: 0, generados: 0 });
    expect(await bloque('primero, ultimo, agregados, tipo', "'70000002', '70000001', 0, 'base'")).toBe('inventario_bloques_rango_ck');
    expect(await bloque('primero, ultimo, agregados, tipo', "'70000001', '70000002', 0, 'otro'")).toBe('inventario_bloques_tipo_ck');
    expect(await bloque('primero, ultimo, agregados, rellenados', "'70000001', '70000010', 5, 1")).toBe('inventario_bloques_rellenados_ck');
    expect(await bloque('primero, ultimo, agregados, rellenados, tipo', "'70000001', '70000010', 5, 6, 'base'")).toBe('inventario_bloques_rellenados_ck');
    expect(await bloque('primero, ultimo, agregados, pasados', "'70000001', '70000010', 5, 1")).toBe('inventario_bloques_pasados_ck');
    expect(await bloque('primero, ultimo, agregados, quitados, pasados, tipo', "'70000001', '70000010', 5, 3, 3, 'base'")).toBe('inventario_bloques_pasados_ck');
    expect(await bloque('primero, ultimo, agregados, generados, tipo', "'70000001', '70000010', 5, 1, 'base'")).toBe('inventario_bloques_generados_ck');
    const tag = (origen: string, conBloque: boolean) => db.query(
      `INSERT INTO inventario_tags (empresa_id, privada_id, numero, estado, origen, bloque_id) SELECT empresa_id, privada_id, '95000005', 'libre', $1, ${conBloque ? 'id' : 'NULL'} FROM inventario_bloques WHERE tipo = 'base' LIMIT 1`, [origen]).then(() => null, (x: { constraint: string }) => x.constraint);
    expect([await tag('generado', false), await tag('importacion', true), await tag('otro', false), await tag('generado', true)]).toEqual(['inventario_tags_origen_ck', 'inventario_tags_origen_ck', 'inventario_tags_origen_ck', null]);
  });

  it('con un inventario base, down se niega con 55000 y no cambia nada', async () => {
    const antes = [await datos(), await reglas(), await seguras()];
    await expect(migracion.down(qr())).rejects.toMatchObject({ code: '55000' });
    expect([await datos(), await reglas(), await seguras()]).toEqual(antes);
  });
});
