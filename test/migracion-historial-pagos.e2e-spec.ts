import { Client } from 'pg';
import type { QueryRunner } from 'typeorm';
import { HistorialPagosImportado1797275500000 } from '../src/db/migraciones/1797275500000-historial-pagos-importado';
import { escenarioHttp } from './arnes';

/**
 * Spec 015, AC-1: `down`/`up` de `historial_pagos_importado` como el dueño (`keyloop_owner`, igual que las migraciones reales),
 * con RLS, las 4 `residente_*`, GRANT sin DELETE y los CHECKs de D-1. Las escrituras de prueba van como superusuario en una
 * transacción que se revierte.
 */
describe('migración historial de pagos importado (spec 015)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  let owner: Client;
  const qr = () => ({ query: (sql: string) => owner.query(sql) }) as unknown as QueryRunner;
  const existe = async (): Promise<boolean> => (await owner.query("SELECT to_regclass('public.historial_pagos_importado') IS NOT NULL AS x")).rows[0].x;
  beforeAll(async () => {
    e = await escenarioHttp([]);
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

  it('AC-1: down quita la tabla; up la regresa con RLS forzada, aislamiento + 4 residente_* RESTRICTIVE y GRANT sin DELETE', async () => {
    const migracion = new HistorialPagosImportado1797275500000();
    await owner.query('BEGIN');
    try {
      await migracion.down(qr());
      expect(await existe()).toBe(false);
      await migracion.up(qr());
      expect(await existe()).toBe(true);
      const politicas = (await owner.query("SELECT policyname, permissive FROM pg_policies WHERE tablename = 'historial_pagos_importado' ORDER BY policyname")).rows;
      expect(politicas).toEqual([
        { policyname: 'aislamiento', permissive: 'PERMISSIVE' },
        ...['residente_delete', 'residente_insert', 'residente_select', 'residente_update'].map((p) => ({ policyname: p, permissive: 'RESTRICTIVE' })),
      ]);
      const [rls] = (await owner.query("SELECT relrowsecurity AS r, relforcerowsecurity AS f FROM pg_class WHERE relname = 'historial_pagos_importado'")).rows;
      expect(rls).toEqual({ r: true, f: true });
      const permiso = async (p: string) => (await owner.query(`SELECT has_table_privilege('keyloop_app', 'historial_pagos_importado', '${p}') AS x`)).rows[0].x;
      expect([await permiso('SELECT'), await permiso('INSERT'), await permiso('UPDATE'), await permiso('DELETE')]).toEqual([true, true, true, false]);
    } finally {
      await owner.query('ROLLBACK');
    }
  });

  it('AC-1: CHECKs de meses (0..120), mes día 1 y desde marzo 2022 (23514) y única por privada, TAG y mes (23505)', async () => {
    const { innovaccess } = e.ids.empresas;
    const { norte } = e.ids.privadas;
    await db.query('BEGIN');
    try {
      const [{ id: imp }] = (await db.query("INSERT INTO importaciones (empresa_id, privada_id, archivo_nombre, archivo_sha256, creada_por) VALUES ($1, $2, 'h.xlsx', 'x', $3) RETURNING id", [innovaccess, norte, e.ids.usuarios['admin.demo']])).rows;
      const fila = async (mes: string, meses: number) => {
        await db.query('SAVEPOINT p');
        try {
          await db.query('INSERT INTO historial_pagos_importado (empresa_id, privada_id, tag_id, mes, meses_pagados, importacion_id) VALUES ($1, $2, $3, $4, $5, $6)', [innovaccess, norte, e.ids.tags['norte:10000001'], mes, meses, imp]);
          await db.query('RELEASE SAVEPOINT p');
          return 'ok';
        } catch (err) {
          await db.query('ROLLBACK TO SAVEPOINT p');
          return (err as { code: string }).code;
        }
      };
      expect(await fila('2022-03-01', 0)).toBe('ok');
      expect(await fila('2022-04-01', 120)).toBe('ok');
      expect(await fila('2022-05-01', 121)).toBe('23514');
      expect(await fila('2022-05-01', -1)).toBe('23514');
      expect(await fila('2022-05-02', 1)).toBe('23514');
      expect(await fila('2022-02-01', 1)).toBe('23514');
      expect(await fila('2022-03-01', 1)).toBe('23505');
    } finally {
      await db.query('ROLLBACK');
    }
  });
});
