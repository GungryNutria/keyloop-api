import { Client } from 'pg';
import type { QueryRunner } from 'typeorm';
import { AccesoSinCodigo1797278300000 } from '../src/db/migraciones/1797278300000-acceso-sin-codigo';
import { escenarioResidente } from './arnes';
import { ayudas, CONTRASENA, R } from './sin-codigo';

/**
 * Spec 031: la migración `acceso-sin-codigo` (4 funciones nuevas y `residente_eliminar_cuenta` reemplazada). Dueño, SECURITY DEFINER,
 * `search_path`, permisos, `down` simétrico (up → down → up, patrón de `migracion-residente-celular.e2e-spec.ts`), las carreras que
 * protegen el candado `cuenta:` y el hash comprobado, y eliminar cuenta contra restablecer.
 */
const NUEVAS = ['residente_crear_cuenta', 'residente_restablecer', 'residente_cambiar_contrasena', 'residente_cuenta_portal'];

describe('migración acceso-sin-codigo (spec 031)', () => {
  let e: Awaited<ReturnType<typeof escenarioResidente>>;
  let h: ReturnType<typeof ayudas>;
  let owner: Client;
  const mig = new AccesoSinCodigo1797278300000();
  const qr = () => ({ query: (sql: string, params?: unknown[]) => owner.query(sql, params) }) as unknown as QueryRunner;
  /** Como el runner de TypeORM: cada migración en su transacción (`SET LOCAL ROLE`). */
  const enTransaccion = async (fn: () => Promise<void>) => {
    await owner.query('BEGIN');
    try {
      await fn();
      await owner.query('COMMIT');
    } catch (x) {
      await owner.query('ROLLBACK');
      throw x;
    }
  };
  /** Dos conexiones de superusuario a la base del escenario, para retener una transacción mientras la otra espera. */
  const dosConexiones = async () => {
    const [a, b] = [new Client({ connectionString: e.base.urlAdmin }), new Client({ connectionString: e.base.urlAdmin })];
    await Promise.all([a.connect(), b.connect()]);
    return { a, b, cerrar: () => Promise.all([a.end(), b.end()]) };
  };

  beforeAll(async () => {
    e = await escenarioResidente({ codigoModo: 'ninguno' });
    h = ayudas(e);
    owner = new Client({ connectionString: e.base.urlOwner });
    await owner.connect();
  });
  afterAll(async () => {
    await owner.end();
    await e.cerrar();
  });

  const funciones = async (nombres: string[]) =>
    (
      await e.admin.query(
        `SELECT p.proname, pg_get_userbyid(p.proowner) AS dueno, p.prosecdef AS definer, p.proconfig::text AS config,
                has_function_privilege('keyloop_app', p.oid, 'EXECUTE') AS app,
                NOT EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0) AS sin_public
         FROM pg_proc p WHERE p.proname = ANY($1) ORDER BY 1`,
        [nombres],
      )
    ).rows;

  it('O-5: las 4 funciones son de keyloop_acceso, SECURITY DEFINER con search_path fijo, y solo keyloop_app (no PUBLIC) las ejecuta', async () => {
    const f = await funciones(NUEVAS);
    expect(f.map((x) => x.proname)).toEqual([...NUEVAS].sort());
    for (const x of f) expect(x).toMatchObject({ dueno: 'keyloop_acceso', definer: true, app: true, sin_public: true });
    for (const x of f) expect(x.config).toContain('search_path=public, pg_temp');
    const eliminar = await funciones(['residente_eliminar_cuenta']);
    expect(eliminar).toHaveLength(1);
    expect(eliminar[0]).toMatchObject({ dueno: 'keyloop_acceso', definer: true, app: true, sin_public: true });
  });

  it('O-5: down borra las 4 funciones y restituye la eliminar original; up las vuelve a crear (simétrico)', async () => {
    const def = async () => (await e.admin.query("SELECT pg_get_functiondef('residente_eliminar_cuenta(uuid)'::regprocedure) AS d")).rows[0].d as string;
    expect(await def()).toContain('advisory');
    await enTransaccion(() => mig.down(qr()));
    expect(await funciones(NUEVAS)).toEqual([]);
    const original = await def();
    expect(original).not.toContain('advisory');
    expect(original).not.toContain('ON CONFLICT');
    expect(original).toContain('avisos_privacidad_bajas');
    await enTransaccion(() => mig.up(qr()));
    expect((await funciones(NUEVAS)).map((x) => x.proname)).toEqual([...NUEVAS].sort());
    expect(await def()).toContain('advisory');
    const celular = h.celularNuevo('87191');
    await e.nuevoResidente(celular);
    expect((await h.crear(celular)).status).toBe(200);
  });

  it('AC-4 (SQL): con la primera creación sin confirmar, la segunda espera el candado `cuenta:` y responde cuenta_ya_existe; sin el candado fallaría con la llave única', async () => {
    const celular = h.celularNuevo('87191');
    await e.nuevoResidente(celular);
    const { a, b, cerrar } = await dosConexiones();
    try {
      await a.query('BEGIN');
      const primera = (await a.query("SELECT * FROM residente_crear_cuenta($1, 'hash-uno', 'sha-uno', 'app', interval '1 day')", [celular])).rows[0];
      expect(primera.resultado).toBe('ok');
      const segunda = b.query("SELECT * FROM residente_crear_cuenta($1, 'hash-dos', 'sha-dos', 'app', interval '1 day')", [celular]);
      await esperarEsperas(e.admin, 1); // la segunda quedó esperando el candado de la primera
      await a.query('COMMIT');
      expect((await segunda).rows[0]).toMatchObject({ resultado: 'cuenta_ya_existe', cuenta_id: null });
      expect((await e.admin.query('SELECT hash FROM cuentas_residente WHERE celular = $1', [celular])).rows).toEqual([{ hash: 'hash-uno' }]);
    } finally {
      await cerrar();
    }
  });

  it('O-5 / 409 CONTRASENA_CAMBIADA (SQL): con un hash que ya no es el comprobado no cambia nada ni cierra sesiones; con el vigente sí', async () => {
    const celular = h.celularNuevo('87191');
    await e.nuevoResidente(celular);
    const alta = await h.crear(celular);
    await h.entrarComoResidente(celular, CONTRASENA);
    const cuenta = (await e.admin.query('SELECT id, hash FROM cuentas_residente WHERE celular = $1', [celular])).rows[0];
    const sesiones = async () => (await e.admin.query('SELECT count(*)::int AS n FROM sesiones_residente WHERE cuenta_id = $1', [cuenta.id])).rows[0].n as number;
    expect(await sesiones()).toBe(2);
    const viejo = (await e.admin.query("SELECT residente_cambiar_contrasena($1, 'hash-que-ya-no-es', 'hash-nuevo', 'sha-actual') AS ok", [cuenta.id])).rows[0].ok;
    expect(viejo).toBe(false);
    expect((await e.admin.query('SELECT hash FROM cuentas_residente WHERE id = $1', [cuenta.id])).rows[0].hash).toBe(cuenta.hash);
    expect(await sesiones()).toBe(2);
    expect((await h.yo(alta.body.token)).status).toBe(200);
    // Con el vigente cambia y deja solo la sesión indicada (aquí ninguna coincide con 'sha-actual': caen las 2)
    const vigente = (await e.admin.query("SELECT residente_cambiar_contrasena($1, $2, 'hash-nuevo', 'sha-actual') AS ok", [cuenta.id, cuenta.hash])).rows[0].ok;
    expect(vigente).toBe(true);
    expect((await e.admin.query('SELECT hash FROM cuentas_residente WHERE id = $1', [cuenta.id])).rows[0].hash).toBe('hash-nuevo');
    expect(await sesiones()).toBe(0);
  });

  it('O-3 (función): dos eliminar_cuenta a la vez no chocan en avisos_privacidad_bajas; solo queda una baja', async () => {
    const celular = h.celularNuevo('87191');
    await e.nuevoResidente(celular);
    expect((await h.crear(celular)).status).toBe(200);
    const cuentaId = (await e.admin.query('SELECT id FROM cuentas_residente WHERE celular = $1', [celular])).rows[0].id as string;
    const { a, b, cerrar } = await dosConexiones();
    try {
      await a.query('BEGIN');
      await a.query('SELECT residente_eliminar_cuenta($1)', [cuentaId]);
      const segunda = b.query('SELECT residente_eliminar_cuenta($1)', [cuentaId]);
      await esperarEsperas(e.admin, 1);
      await a.query('COMMIT');
      await expect(segunda).resolves.toBeDefined();
      expect((await e.admin.query('SELECT count(*)::int AS n FROM avisos_privacidad_bajas WHERE cuenta_id = $1', [cuentaId])).rows[0].n).toBe(1);
    } finally {
      await cerrar();
    }
  });

  it('O-3 (HTTP): restablecer y eliminar cuenta a la vez dan 200/409 y 204, nunca 500, con una sola baja', async () => {
    const celular = h.celularNuevo('87191');
    const titular = await e.nuevoResidente(celular);
    const alta = await h.crear(celular);
    const cuentaId = (await e.admin.query('SELECT id FROM cuentas_residente WHERE celular = $1', [celular])).rows[0].id as string;
    const admin = await h.panel('admin.demo');
    const candado = new Client({ connectionString: e.base.urlAdmin });
    await candado.connect();
    try {
      await candado.query('BEGIN');
      await candado.query("SELECT pg_advisory_xact_lock(hashtext('cuenta:' || $1))", [celular]);
      const pedidos = Promise.all([h.restablecer(admin, titular), e.api(alta.body.token, h.nuevaIp()).post(`${R}/cuenta/eliminar`, { contrasena: CONTRASENA })]);
      await esperarEsperas(e.admin, 2);
      await candado.query('COMMIT');
      const [rest, elim] = await pedidos;
      expect([rest.status === 200 || rest.status === 409, elim.status]).toEqual([true, 204]);
      expect((await e.admin.query('SELECT count(*)::int AS n FROM avisos_privacidad_bajas WHERE cuenta_id = $1', [cuentaId])).rows[0].n).toBe(1);
      expect((await e.admin.query('SELECT count(*)::int AS n FROM cuentas_residente WHERE celular = $1', [celular])).rows[0].n).toBe(0);
    } finally {
      await candado.end();
    }
  });
});

/** Espera a que al menos `n` conexiones de la base estén esperando un candado. */
async function esperarEsperas(db: Client, n: number): Promise<void> {
  for (let i = 0; i < 200; i++) {
    const r = (await db.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'")).rows[0].n as number;
    if (r >= n) return;
    await new Promise((x) => setTimeout(x, 25));
  }
  throw new Error(`nadie esperó el candado (${n})`);
}
