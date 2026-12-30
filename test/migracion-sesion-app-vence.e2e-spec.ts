import { Client } from 'pg';
import type { QueryRunner } from 'typeorm';
import { SesionAppVence1797280600000 } from '../src/db/migraciones/1797280600000-sesion-app-vence';
import { CONTRASENA_F1R, cookieResidente, escenarioResidente } from './arnes';

const R = '/api/v1/residente';
const MARIA = '8710000001';

/**
 * Spec 055 (T-5a, AC-8): la sesión de la app pasa a vencer como la web. `up` y `down` corren como el dueño (`keyloop_owner`, sin
 * BYPASSRLS), cada uno en su transacción, igual que las migraciones reales: con FORCE el dueño no ve filas, así que sin el `NO FORCE` el
 * DELETE no borraría nada y `SET NOT NULL` fallaría. El superusuario (`e.admin`) solo prepara y lee. Las pruebas van en orden.
 */
describe('migración sesion-app-vence (spec 055)', () => {
  let e: Awaited<ReturnType<typeof escenarioResidente>>;
  let owner: Client;
  const migracion = new SesionAppVence1797280600000();
  const qr = { query: (sql: string, params?: unknown[]) => owner.query(sql, params) } as unknown as QueryRunner;
  const correr = async (que: 'up' | 'down') => {
    await owner.query('BEGIN');
    try {
      await migracion[que](qr);
      await owner.query('COMMIT');
    } catch (x) {
      await owner.query('ROLLBACK');
      throw x;
    }
  };
  const entrarApp = async () => (await e.api().post(`${R}/sesion`, { celular: MARIA, contrasena: CONTRASENA_F1R })).body.token as string;
  const sesiones = async () =>
    (await e.admin.query('SELECT canal, expira_en IS NOT NULL AS vence FROM sesiones_residente ORDER BY canal')).rows as { canal: string; vence: boolean }[];
  const estructura = async () => ({
    ...(await e.admin.query(
      `SELECT (SELECT attnotnull FROM pg_attribute WHERE attrelid = 'sesiones_residente'::regclass AND attname = 'expira_en') AS obligatoria,
              EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sesiones_residente_expira_ck') AS ck,
              (SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = 'sesiones_residente'::regclass) AS rls`,
    )).rows[0],
    // El CREATE OR REPLACE conserva firma, dueño y permisos.
    funciones: (await e.admin.query(
      `SELECT p.oid::regprocedure::text AS f, pg_get_userbyid(p.proowner) AS dueno, p.prosecdef AS definer, has_function_privilege('keyloop_app', p.oid, 'EXECUTE') AS app,
              EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0) AS publica
       FROM pg_proc p WHERE p.proname IN ('residente_crear_sesion', 'residente_resolver_sesion') ORDER BY 1`,
    )).rows,
    esquema: (await e.admin.query("SELECT has_schema_privilege('keyloop_acceso', 'public', 'CREATE') AS crear")).rows[0].crear,
  });
  const FUNCIONES = ['residente_crear_sesion(uuid,text,text,interval)', 'residente_resolver_sesion(text,text,interval)']
    .map((f) => ({ f, dueno: 'keyloop_acceso', definer: true, app: true, publica: false }));
  const NUEVA = { obligatoria: true, ck: false, rls: true, funciones: FUNCIONES, esquema: false };
  const ANTERIOR = { obligatoria: false, ck: true, rls: true, funciones: FUNCIONES, esquema: false };

  beforeAll(async () => {
    e = await escenarioResidente();
    owner = new Client({ connectionString: e.base.urlOwner });
    await owner.connect();
  });
  afterAll(async () => {
    await owner?.end();
    await e?.cerrar();
  });

  it('con la migración, toda sesión vence', async () => {
    expect(await estructura()).toEqual(NUEVA);
    await entrarApp();
    expect(await sesiones()).toEqual([{ canal: 'app', vence: true }]);
  });

  it('down: cierra las sesiones de la app, conserva las de la web y vuelve la app sin vencimiento', async () => {
    const cookie = cookieResidente(await e.web().post(`${R}/sesion`, { celular: MARIA, contrasena: CONTRASENA_F1R })) as string;
    await correr('down');
    expect(await estructura()).toEqual(ANTERIOR);
    expect(await sesiones()).toEqual([{ canal: 'web', vence: true }]);
    expect((await e.web(cookie).get(`${R}/yo`)).status).toBe(200);
    // Discriminante: con las funciones anteriores, dos años sin uso no la vencen.
    const token = await entrarApp();
    await e.admin.query("UPDATE sesiones_residente SET ultima_actividad = now() - interval '2 years' WHERE canal = 'app'");
    expect((await e.api(token).get(`${R}/yo`)).status).toBe(200);
  });

  it('up: la sesión de la app sin vencimiento da 401 y la de la web sigue; la nueva vence; bajar y subir otra vez deja lo mismo', async () => {
    const cookie = cookieResidente(await e.web().post(`${R}/sesion`, { celular: MARIA, contrasena: CONTRASENA_F1R })) as string;
    const vieja = await entrarApp();
    expect(await sesiones()).toContainEqual({ canal: 'app', vence: false });
    await correr('up');
    expect(await estructura()).toEqual(NUEVA);
    expect((await sesiones()).every((s) => s.canal === 'web' && s.vence)).toBe(true);
    expect((await e.api(vieja).get(`${R}/yo`)).status).toBe(401);
    expect((await e.web(cookie).get(`${R}/yo`)).status).toBe(200);

    const nueva = await entrarApp();
    expect((await e.api(nueva).get(`${R}/yo`)).status).toBe(200);
    await e.admin.query("UPDATE sesiones_residente SET ultima_actividad = now() - interval '7 days 1 minute' WHERE canal = 'app'");
    expect((await e.api(nueva).get(`${R}/yo`)).status).toBe(401);

    await correr('down');
    await correr('up');
    expect(await estructura()).toEqual(NUEVA);
  });
});
