import { Client } from 'pg';
import type { QueryRunner } from 'typeorm';
import { ProyeccionesHistorial1797275600000 } from '../src/db/migraciones/1797275600000-proyecciones-historial';
import { escenarioHttp } from './arnes';

/**
 * Spec 014, AC-1 (D-13): `down`/`up` de `proyecciones_historial` como el dueño (`keyloop_owner`, igual que las migraciones reales),
 * con RLS forzada, `aislamiento` + 4 `residente_*`, GRANT solo SELECT e INSERT y los CHECKs. Las escrituras de prueba van como
 * superusuario en una transacción que se revierte.
 */
describe('migración histórico de proyecciones (spec 014)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  let owner: Client;
  const qr = () => ({ query: (sql: string) => owner.query(sql) }) as unknown as QueryRunner;
  const existe = async (): Promise<boolean> => (await owner.query("SELECT to_regclass('public.proyecciones_historial') IS NOT NULL AS x")).rows[0].x;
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

  it('AC-1: down quita la tabla; up la regresa con RLS forzada, aislamiento + 4 residente_* RESTRICTIVE y GRANT solo SELECT e INSERT', async () => {
    const migracion = new ProyeccionesHistorial1797275600000();
    await owner.query('BEGIN');
    try {
      await migracion.down(qr());
      expect(await existe()).toBe(false);
      await migracion.up(qr());
      expect(await existe()).toBe(true);
      const politicas = (await owner.query("SELECT policyname, permissive FROM pg_policies WHERE tablename = 'proyecciones_historial' ORDER BY policyname")).rows;
      expect(politicas).toEqual([
        { policyname: 'aislamiento', permissive: 'PERMISSIVE' },
        ...['residente_delete', 'residente_insert', 'residente_select', 'residente_update'].map((p) => ({ policyname: p, permissive: 'RESTRICTIVE' })),
      ]);
      const [rls] = (await owner.query("SELECT relrowsecurity AS r, relforcerowsecurity AS f FROM pg_class WHERE relname = 'proyecciones_historial'")).rows;
      expect(rls).toEqual({ r: true, f: true });
      const permiso = async (p: string) => (await owner.query(`SELECT has_table_privilege('keyloop_app', 'proyecciones_historial', '${p}') AS x`)).rows[0].x;
      expect([await permiso('SELECT'), await permiso('INSERT'), await permiso('UPDATE'), await permiso('DELETE')]).toEqual([true, true, false, false]);
    } finally {
      await owner.query('ROLLBACK');
    }
  });

  it('AC-1: CHECKs (probable ≤ z ≤ x, rango, Y solo en M, confianza 0..1000, mes día 1, parametros v1) y única por corrida, privada y mes', async () => {
    const { innovaccess } = e.ids.empresas;
    const { norte } = e.ids.privadas;
    const corrida = '00000000-0000-4000-8000-0000000000c1';
    await db.query('BEGIN');
    try {
      const fila = async (cambios: Record<string, unknown> = {}) => {
        const v = {
          mes_objetivo: '2026-12-01', horizonte: 1, x_centavos: 27000, y_centavos: 35000, z_centavos: 18000, probable_centavos: 16000,
          rango_min_centavos: 43000, rango_max_centavos: 53000, confianza_decimas: 500, parametros: '{"version": 1}', omitidas: '[]', ...cambios,
        };
        await db.query('SAVEPOINT p');
        try {
          await db.query(
            `INSERT INTO proyecciones_historial (empresa_id, privada_id, corrida_id, fecha_corrida, mes_objetivo, horizonte, x_centavos, y_centavos, z_centavos,
               probable_centavos, rango_min_centavos, rango_max_centavos, confianza_decimas, conteos, mezcla, parametros, omitidas)
             VALUES ($1, $2, $3, '2026-12-05', $4, $5, $6, $7, $8, $9, $10, $11, $12, '{}', '{}', $13, $14)`,
            [innovaccess, norte, corrida, v.mes_objetivo, v.horizonte, v.x_centavos, v.y_centavos, v.z_centavos, v.probable_centavos, v.rango_min_centavos, v.rango_max_centavos, v.confianza_decimas, v.parametros, v.omitidas],
          );
          await db.query('RELEASE SAVEPOINT p');
          return 'ok';
        } catch (err) {
          await db.query('ROLLBACK TO SAVEPOINT p');
          return (err as { code: string }).code;
        }
      };
      // Y > X es válido (D-21): adelantos o anualidades.
      expect(await fila()).toBe('ok');
      expect(await fila({ mes_objetivo: '2027-01-01', horizonte: 2, y_centavos: null, rango_min_centavos: 8000, rango_max_centavos: 18000 })).toBe('ok');
      expect(await fila({ mes_objetivo: '2027-02-01', probable_centavos: 18001 })).toBe('23514'); // probable > z
      expect(await fila({ mes_objetivo: '2027-02-01', z_centavos: 27001 })).toBe('23514'); // z > x
      expect(await fila({ mes_objetivo: '2027-02-01', rango_max_centavos: 53001 })).toBe('23514'); // rango_max − Y > Z
      expect(await fila({ mes_objetivo: '2027-02-01', rango_min_centavos: 34999 })).toBe('23514'); // rango_min < Y
      expect(await fila({ mes_objetivo: '2027-02-01', horizonte: 2 })).toBe('23514'); // Y fuera de M
      expect(await fila({ mes_objetivo: '2027-02-01', y_centavos: null, rango_min_centavos: 8000, rango_max_centavos: 18000 })).toBe('23514'); // M sin Y
      expect(await fila({ mes_objetivo: '2027-02-01', horizonte: 4, y_centavos: null, rango_min_centavos: 8000, rango_max_centavos: 18000 })).toBe('23514');
      expect(await fila({ mes_objetivo: '2027-02-01', confianza_decimas: 1001 })).toBe('23514');
      expect(await fila({ mes_objetivo: '2027-02-02' })).toBe('23514');
      expect(await fila({ mes_objetivo: '2027-02-01', parametros: '{"version": 2}' })).toBe('23514');
      expect(await fila({ mes_objetivo: '2027-02-01', omitidas: '{}' })).toBe('23514'); // DV-7: omitidas es un arreglo
      expect(await fila()).toBe('23505');
    } finally {
      await db.query('ROLLBACK');
    }
  });
});
