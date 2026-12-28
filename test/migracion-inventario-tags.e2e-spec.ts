import { Client } from 'pg';
import type { QueryRunner } from 'typeorm';
import { InventarioTags1797279200000 } from '../src/db/migraciones/1797279200000-inventario-tags';
import { escenarioHttp } from './arnes';

/** Spec 041, I2: tablas del inventario; lo que ya existe entra entregado y `down` se niega si hay algo capturado. Corre con el dueño. */
describe('migración inventario de TAGs (spec 041)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let owner: Client;
  let db: Client;
  const qr = () => ({ query: (sql: string, params?: unknown[]) => owner.query(sql, params) }) as unknown as QueryRunner;
  const migracion = new InventarioTags1797279200000();
  const tablas = async () => (await db.query(
    `SELECT c.relname AS t, c.relrowsecurity AS rls, c.relforcerowsecurity AS forzada, (SELECT count(*)::int FROM pg_policies p WHERE p.tablename = c.relname) AS politicas,
       has_table_privilege('keyloop_app', c.oid, 'INSERT') AS inserta, has_table_privilege('keyloop_app', c.oid, 'UPDATE') AS edita, has_table_privilege('keyloop_app', c.oid, 'DELETE') AS borra
     FROM pg_class c WHERE c.relname IN ('inventario_bloques', 'inventario_tags', 'tags') AND c.relkind = 'r' ORDER BY 1`)).rows.filter((x) => x.t !== 'tags' || !x.forzada);
  const inventario = async () => (await db.query('SELECT privada_id, numero, estado, origen, estado_desde FROM inventario_tags ORDER BY privada_id, numero')).rows;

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

  it('down se niega con 55000 si hay bloques o números que no están entregados, y no cambia nada', async () => {
    const antes = [await tablas(), (await inventario()).length];
    await expect(migracion.down(qr())).rejects.toMatchObject({ code: '55000' });
    await db.query("DELETE FROM inventario_tags WHERE estado = 'libre'");
    await db.query("UPDATE inventario_tags SET origen = 'existente', bloque_id = NULL");
    await db.query('DELETE FROM inventario_bloques');
    await db.query("UPDATE inventario_tags SET estado = 'bloqueado', motivo_bloqueo = 'perdido' WHERE numero = '10000003'");
    await expect(migracion.down(qr())).rejects.toMatchObject({ code: '55000' });
    expect([await tablas(), antes[1]]).toEqual(antes);
    await db.query("UPDATE inventario_tags SET estado = 'entregado', motivo_bloqueo = NULL WHERE numero = '10000003'");
  });

  it('up con datos: cada número con asignación actual entra una vez, entregado (también los cancelados), por privada; down y up repetibles', async () => {
    const seguras = { rls: true, forzada: true, politicas: 5, inserta: true, edita: true, borra: false };
    // Un número que ya tuvo otra persona (I1) y uno cancelado.
    await db.query("UPDATE tags SET estado_admin = 'cancelado' WHERE numero = '10000004'");
    await db.query("INSERT INTO tags (empresa_id, privada_id, numero, titular_id, estado_admin, asignacion_actual) SELECT empresa_id, privada_id, numero, titular_id, 'cancelado', false FROM tags WHERE numero = '10000003'");
    await migracion.down(qr());
    await migracion.down(qr());
    expect(await tablas()).toEqual([]); // y `tags` sigue forzada
    await migracion.up(qr());
    expect(await tablas()).toEqual([{ t: 'inventario_bloques', ...seguras }, { t: 'inventario_tags', ...seguras }]);
    const esperado = (await db.query('SELECT privada_id, numero, creado_en FROM tags WHERE asignacion_actual ORDER BY privada_id, numero')).rows;
    expect(await inventario()).toEqual(esperado.map((x) => ({ privada_id: x.privada_id, numero: x.numero, estado: 'entregado', origen: 'existente', estado_desde: x.creado_en })));
    expect(esperado).toHaveLength(9);
    await migracion.up(qr());
    expect(await inventario()).toHaveLength(9);
  });

  it('las reglas de la tabla: un número por privada, 8 dígitos, motivo solo en los bloqueados y el bloque solo en los de bloque', async () => {
    const meter = (columnas: string, valores: string) =>
      db.query(`INSERT INTO inventario_tags (empresa_id, privada_id, ${columnas}) SELECT empresa_id, id, ${valores} FROM privadas WHERE id = $1`, [e.ids.privadas.norte]).then(() => null, (x: { code: string; constraint: string }) => [x.code, x.constraint]);
    expect(await meter('numero, estado, origen', "'10000001', 'libre', 'existente'")).toEqual(['23505', 'inventario_tags_numero_uq']);
    expect(await meter('numero, estado, origen', "'1000000a', 'libre', 'existente'")).toEqual(['23514', 'inventario_tags_numero_ck']);
    expect(await meter('numero, estado, origen', "'89000001', 'bloqueado', 'existente'")).toEqual(['23514', 'inventario_tags_motivo_ck']);
    expect(await meter('numero, estado, motivo_bloqueo, origen', "'89000001', 'libre', 'perdido', 'existente'")).toEqual(['23514', 'inventario_tags_motivo_ck']);
    expect(await meter('numero, estado, origen', "'89000001', 'libre', 'bloque'")).toEqual(['23514', 'inventario_tags_origen_ck']);
  });
});
