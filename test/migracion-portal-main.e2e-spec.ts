import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';
import type { MigrationInterface, QueryRunner } from 'typeorm';
import { crearDs } from './arnes';

/**
 * Spec 025 y 055: el portal llega a producción cuando su base ya va en `1797280800000-pre-registro` o más adelante (`1797280900000-frase-del-dia`, `1797281000000-avisos-equipo`, `1797281100000-corregir-cortes`), así que `1797277700000-terminos-aceptaciones` y
 * `1797280600000-sesion-app-vence` corren después. El resultado tiene que ser el mismo que en una instalación nueva, y debe poder bajarse y volver a subir.
 */
type Clase = new () => MigrationInterface;
const DIR = join(__dirname, '../src/db/migraciones');
const TARDIAS = ['TerminosAceptaciones1797277700000', 'SesionAppVence1797280600000'];

describe('migraciones del portal sobre la base de producción (en 80800, 80900, 81000 y 81100)', () => {
  let admin: Client;
  let todas: Clase[];
  const bases: string[] = [];
  const url = (rol: string, nombre: string) => (process.env.TEST_DB_APP_URL as string).replace('keyloop_app:app', rol).replace(/\/keyloop_test$/, `/${nombre}`);
  const urlAdmin = (nombre: string) => Object.assign(new URL(process.env.TEST_PG_ADMIN_URL_USADA as string), { pathname: `/${nombre}` }).toString();

  beforeAll(async () => {
    const archivos = readdirSync(DIR).filter((a) => Number(a.slice(0, 13)) <= 1797281100000).sort();
    todas = await Promise.all(archivos.map(async (a) => Object.values((await import(join(DIR, a))) as Record<string, Clase>)[0]));
    expect(todas.slice(-4).map((m) => m.name)).toEqual(['PreRegistro1797280800000', 'FraseDelDia1797280900000', 'AvisosEquipo1797281000000', 'CorregirCortes1797281100000']);
    admin = new Client({ connectionString: process.env.TEST_PG_ADMIN_URL_USADA });
    await admin.connect();
  });
  afterAll(async () => {
    for (const b of bases) await admin.query(`DROP DATABASE IF EXISTS ${b} WITH (FORCE)`);
    await admin.end();
  });

  const nueva = async () => {
    const nombre = `keyloop_p_${Math.random().toString(16).slice(2, 10)}`;
    await admin.query(`CREATE DATABASE ${nombre} OWNER keyloop_owner`);
    bases.push(nombre);
    return nombre;
  };
  const migrar = async (nombre: string, migrations: Clase[]) => {
    const ds = crearDs(url('keyloop_owner:owner', nombre), 1);
    Object.assign(ds.options, { migrations });
    await ds.initialize();
    try {
      return (await ds.runMigrations({ transaction: 'each' })).map((m) => m.name);
    } finally {
      await ds.destroy();
    }
  };
  /** Columnas, restricciones, índices, políticas, permisos, triggers y funciones. */
  const foto = async (nombre: string) => {
    const c = new Client({ connectionString: urlAdmin(nombre) });
    await c.connect();
    try {
      const partes = [
        "SELECT table_name || '.' || column_name || ' ' || data_type || ' ' || is_nullable || ' ' || COALESCE(column_default, '') AS x FROM information_schema.columns WHERE table_schema = 'public'",
        "SELECT conrelid::regclass || ' ' || conname || ' ' || pg_get_constraintdef(oid) AS x FROM pg_constraint WHERE connamespace = 'public'::regnamespace AND conrelid <> 0",
        "SELECT indexdef AS x FROM pg_indexes WHERE schemaname = 'public'",
        "SELECT tablename || ' ' || policyname || ' ' || permissive || ' ' || roles::text || ' ' || cmd || ' ' || COALESCE(qual, '') || ' ' || COALESCE(with_check, '') AS x FROM pg_policies",
        "SELECT c.relname || ' ' || c.relforcerowsecurity || ' ' || a.grantee::regrole || ' ' || a.privilege_type AS x FROM pg_class c, aclexplode(c.relacl) a WHERE c.relnamespace = 'public'::regnamespace AND a.grantee <> 0",
        "SELECT tgrelid::regclass || ' ' || pg_get_triggerdef(oid) AS x FROM pg_trigger WHERE NOT tgisinternal",
        "SELECT oid::regprocedure || ' ' || md5(prosrc) || ' ' || prosecdef || ' ' || pg_get_userbyid(proowner) || ' ' || (SELECT COALESCE(string_agg(a::text, ',' ORDER BY a::text), '') FROM unnest(proacl) a) AS x FROM pg_proc WHERE pronamespace = 'public'::regnamespace",
      ];
      const filas: string[] = [];
      for (const sql of partes) filas.push(...(await c.query(sql)).rows.map((f) => f.x as string).sort());
      return filas;
    } finally {
      await c.end();
    }
  };

  it.each([['80800', 3], ['80900', 2], ['81000', 1], ['81100', 0]] as const)('con la base en %s aplica solo las dos que faltan, queda como una instalación nueva, y baja y sube igual', async (_base, sinLasUltimas) => {
    const hasta = todas.slice(0, todas.length - sinLasUltimas);
    const [referencia, produccion] = [await nueva(), await nueva()];
    await migrar(referencia, hasta);
    await migrar(produccion, hasta.filter((m) => !TARDIAS.includes(m.name)));
    const antes = await foto(produccion);
    expect(antes.some((x) => x.startsWith('terminos_aceptaciones.'))).toBe(false);

    // Una sesión de la app de antes, que no vencía, y una de la web
    const c = new Client({ connectionString: urlAdmin(produccion) });
    await c.connect();
    await c.query("INSERT INTO cuentas_residente (celular, hash) VALUES ('8710000001', 'x')");
    await c.query("INSERT INTO sesiones_residente (cuenta_id, token_sha256, canal, expira_en) SELECT id, 'app', 'app', NULL FROM cuentas_residente UNION ALL SELECT id, 'web', 'web', now() + interval '30 days' FROM cuentas_residente");

    expect(await migrar(produccion, hasta)).toEqual(TARDIAS);
    const despues = await foto(produccion);
    expect(despues).toEqual(await foto(referencia));
    expect((await c.query('SELECT 1 FROM sesiones_residente WHERE expira_en IS NULL')).rowCount).toBe(0);
    await c.end();

    const owner = new Client({ connectionString: url('keyloop_owner:owner', produccion) });
    await owner.connect();
    for (const nombre of [...TARDIAS].reverse()) {
      const m = new (hasta.find((x) => x.name === nombre) as Clase)();
      await owner.query('BEGIN');
      await m.down({ query: (sql: string, p?: unknown[]) => owner.query(sql, p).then((r) => r.rows) } as unknown as QueryRunner);
      await owner.query('DELETE FROM migrations WHERE name = $1', [nombre]);
      await owner.query('COMMIT');
    }
    await owner.end();
    expect(await foto(produccion)).toEqual(antes);
    expect(await migrar(produccion, hasta)).toEqual(TARDIAS);
    expect(await foto(produccion)).toEqual(despues);
  }, 120_000);
});
