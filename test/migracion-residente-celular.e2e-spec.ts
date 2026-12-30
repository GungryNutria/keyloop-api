import { Client } from 'pg';
import type { QueryRunner } from 'typeorm';
import { ResidenteCelular1797276100000 } from '../src/db/migraciones/1797276100000-residente-celular';
import { ResidenteSesionWeb1797276200000 } from '../src/db/migraciones/1797276200000-residente-sesion-web';
import { SesionAppVence1797280600000 } from '../src/db/migraciones/1797280600000-sesion-app-vence';
import { CambiarCelular1797281400000 } from '../src/db/migraciones/1797281400000-cambiar-celular';
import { escenarioResidente } from './arnes';

const R = '/api/v1/residente';

/**
 * Spec 020 (T-1, T-4, AC-4): la cuenta de residente pasa de correo a celular. La migración vacía las cuentas de la PoC (H7),
 * cambia columnas, índice y funciones `residente_*` (dueño `keyloop_acceso`, solo `keyloop_app` las ejecuta) y `down` es
 * simétrico (up → down → up). La de la sesión web agrega `canal` y `expira_en`.
 */
describe('migraciones residente-celular y residente-sesion-web (spec 020, AC-4)', () => {
  let e: Awaited<ReturnType<typeof escenarioResidente>>;
  let db: Client;
  const qr = () => ({ query: (sql: string, params?: unknown[]) => db.query(sql, params) }) as unknown as QueryRunner;
  const celular = new ResidenteCelular1797276100000();
  const web = new ResidenteSesionWeb1797276200000();
  const vence = new SesionAppVence1797280600000();
  const titular = new CambiarCelular1797281400000();
  /** Como el runner de TypeORM: cada migración en su transacción (los `SET LOCAL ROLE` lo necesitan). */
  const enTransaccion = async (fn: () => Promise<void>) => {
    await db.query('BEGIN');
    try {
      await fn();
      await db.query('COMMIT');
    } catch (x) {
      await db.query('ROLLBACK');
      throw x;
    }
  };

  const estructura = async () => {
    const columnas = (await db.query(
      `SELECT table_name || '.' || column_name AS c FROM information_schema.columns
       WHERE (table_name IN ('cuentas_residente', 'codigos_residente') AND column_name IN ('correo', 'celular'))
          OR (table_name = 'sesiones_residente' AND column_name IN ('canal', 'expira_en')) ORDER BY 1`,
    )).rows.map((f: { c: string }) => f.c);
    const indices = (await db.query("SELECT indexname FROM pg_indexes WHERE indexname LIKE 'titulares_%_residente' ORDER BY 1")).rows.map((f: { indexname: string }) => f.indexname);
    const funciones = (await db.query(
      `SELECT p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' AS f, pg_get_userbyid(p.proowner) AS dueno,
              has_function_privilege('keyloop_app', p.oid, 'EXECUTE') AS app
       FROM pg_proc p WHERE p.proname IN ('residente_estado_correo', 'residente_estado_celular', 'residente_titulares', 'residente_resolver_sesion', 'residente_crear_sesion', 'residente_fijar_contrasena')
       ORDER BY 1`,
    )).rows;
    return { columnas, indices, funciones };
  };
  const cuantas = async () =>
    (await db.query('SELECT (SELECT count(*)::int FROM cuentas_residente) AS cuentas, (SELECT count(*)::int FROM sesiones_residente) AS sesiones, (SELECT count(*)::int FROM codigos_residente) AS codigos')).rows[0];

  const CELULAR = {
    columnas: ['codigos_residente.celular', 'cuentas_residente.celular', 'sesiones_residente.canal', 'sesiones_residente.expira_en'],
    indices: ['titulares_celular_residente'],
    funciones: [
      { f: 'residente_crear_sesion(p_cuenta uuid, p_token_sha text, p_canal text, p_vida interval)', dueno: 'keyloop_acceso', app: true },
      { f: 'residente_estado_celular(p_celular text)', dueno: 'keyloop_acceso', app: true },
      { f: 'residente_fijar_contrasena(p_celular text, p_proposito text, p_verificacion_sha text, p_hash text, p_token_sha text, p_canal text, p_vida interval)', dueno: 'keyloop_acceso', app: true },
      { f: 'residente_resolver_sesion(p_token_sha text, p_canal text, p_inactividad interval)', dueno: 'keyloop_acceso', app: true },
      { f: 'residente_titulares(p_celular text)', dueno: 'keyloop_acceso', app: false },
    ],
  };
  const CORREO = {
    columnas: ['codigos_residente.correo', 'cuentas_residente.correo'],
    indices: ['titulares_correo_residente'],
    funciones: [
      { f: 'residente_crear_sesion(p_cuenta uuid, p_token_sha text)', dueno: 'keyloop_acceso', app: true },
      { f: 'residente_estado_correo(p_correo text)', dueno: 'keyloop_acceso', app: true },
      { f: 'residente_fijar_contrasena(p_correo text, p_proposito text, p_verificacion_sha text, p_hash text, p_token_sha text)', dueno: 'keyloop_acceso', app: true },
      { f: 'residente_resolver_sesion(p_token_sha text)', dueno: 'keyloop_acceso', app: true },
      { f: 'residente_titulares(p_correo text)', dueno: 'keyloop_acceso', app: false },
    ],
  };

  beforeAll(async () => {
    e = await escenarioResidente();
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  it('tras las migraciones la cuenta es por celular, con canal y vencimiento de sesión', async () => {
    expect(await estructura()).toEqual(CELULAR);
    // María (semilla F1-R) tiene cuenta por celular
    expect((await db.query('SELECT celular FROM cuentas_residente')).rows).toEqual([{ celular: '8710000001' }]);
  });

  it('down vuelve al correo vaciando las cuentas; up vacía las de la PoC; up → down → up deja todo igual y la app funciona', async () => {
    await e.activar('8710000003'); // Ana: una sesión de la app
    await enTransaccion(() => titular.down(qr())); // posterior: su liga apunta a las cuentas que `celular.down` vacía
    await enTransaccion(() => vence.down(qr())); // posterior: quita el CHECK que `web.down` borra
    await enTransaccion(() => web.down(qr()));
    await enTransaccion(() => celular.down(qr()));
    expect(await estructura()).toEqual(CORREO);
    expect(await cuantas()).toEqual({ cuentas: 0, sesiones: 0, codigos: 0 });

    // Una cuenta de la PoC por correo, con su sesión y un código
    const [{ id }] = (await db.query("INSERT INTO cuentas_residente (correo, hash) VALUES ('ana.prueba@example.com', 'x') RETURNING id")).rows;
    await db.query("INSERT INTO sesiones_residente (cuenta_id, token_sha256) VALUES ($1, 'abc')", [id]);
    await db.query("INSERT INTO codigos_residente (id, correo, proposito, codigo_sha256, expira_en) VALUES (gen_random_uuid(), 'ana.prueba@example.com', 'activar', 'x', now())");
    await expect(db.query("INSERT INTO cuentas_residente (correo, hash) VALUES ('Mayusculas@example.com', 'x')")).rejects.toThrow(/cuentas_residente_correo_ck/);

    await enTransaccion(() => celular.up(qr()));
    await enTransaccion(() => web.up(qr()));
    expect(await estructura()).toEqual(CELULAR);
    expect(await cuantas()).toEqual({ cuentas: 0, sesiones: 0, codigos: 0 });
    await expect(db.query("INSERT INTO cuentas_residente (celular, hash) VALUES ('871000000', 'x')")).rejects.toThrow(/cuentas_residente_celular_ck/);
    await expect(db.query("INSERT INTO sesiones_residente (cuenta_id, token_sha256, canal) VALUES (gen_random_uuid(), 'y', 'web')")).rejects.toThrow(/sesiones_residente_expira_ck/);
    await enTransaccion(() => vence.up(qr()));
    await enTransaccion(() => titular.up(qr()));
    expect(await estructura()).toEqual(CELULAR);

    // Con las cuentas vacías, Ana se vuelve a activar por celular y entra
    await e.envejecerCodigos('8710000003', '2 minutes');
    const { token } = await e.activar('8710000003', 'clave-otra-123', '203.0.113.140');
    expect((await e.api(token).get(`${R}/yo`)).body).toMatchObject({ celular: '8710000003', titulares: [{ nombre: 'Ana Prueba' }] });
  });
});
