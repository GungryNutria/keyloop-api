import { Client } from 'pg';
import type { QueryRunner } from 'typeorm';
import { PreRegistro1797280800000 } from '../src/db/migraciones/1797280800000-pre-registro';
import { escenarioHttp } from './arnes';

/** Spec 051: columnas, candados y permisos del pre-registro; `down` se niega si ya hay alguno. Corre con el dueño, cada sentido en su transacción. */
describe('migración pre-registro (spec 051)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let owner: Client;
  let db: Client;
  const migracion = new PreRegistro1797280800000();
  const qr = () => ({ query: (sql: string, params?: unknown[]) => owner.query(sql, params) }) as unknown as QueryRunner;
  const correr = async (sentido: 'up' | 'down') => {
    await owner.query('BEGIN');
    try {
      await migracion[sentido](qr());
      await owner.query('COMMIT');
    } catch (x) {
      await owner.query('ROLLBACK');
      throw x;
    }
  };
  const TABLAS = ['altas_en_espera', 'documentos_titular', 'enlaces_pre_registro'];
  const lista = async (sql: string): Promise<string[]> => (await db.query(sql, [TABLAS])).rows.map((r) => r.x as string);
  const esquema = async () => ({
    columnas: await lista("SELECT table_name || '.' || column_name || ' ' || data_type || ' ' || is_nullable || ' ' || COALESCE(column_default, '') AS x FROM information_schema.columns WHERE table_name = ANY($1) ORDER BY 1"),
    restricciones: await lista("SELECT conrelid::regclass::text || ' ' || conname || ' ' || pg_get_constraintdef(oid) AS x FROM pg_constraint WHERE conrelid::regclass::text = ANY($1) ORDER BY 1"),
    indices: await lista('SELECT indexdef AS x FROM pg_indexes WHERE tablename = ANY($1) ORDER BY 1'),
    politicas: await lista("SELECT tablename || ' ' || policyname || ' ' || permissive || ' ' || cmd || ' ' || COALESCE(qual, '') || ' ' || COALESCE(with_check, '') AS x FROM pg_policies WHERE tablename = ANY($1) ORDER BY 1"),
    permisos: await lista("SELECT table_name || '.' || column_name || ' ' || grantee || ' ' || privilege_type AS x FROM information_schema.column_privileges WHERE table_name = ANY($1) AND grantee IN ('keyloop_app', 'keyloop_acceso') ORDER BY 1"),
    forzadas: await lista("SELECT relname || ' ' || relrowsecurity || ' ' || relforcerowsecurity AS x FROM pg_class WHERE relkind = 'r' AND relname = ANY($1) ORDER BY 1"),
    resolver: (await db.query("SELECT pg_get_userbyid(proowner) AS de, prosecdef AS definer, has_function_privilege('public', oid, 'EXECUTE') AS todos, has_function_privilege('keyloop_app', oid, 'EXECUTE') AS app FROM pg_proc WHERE proname = 'pre_registro_resolver'")).rows,
  });

  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo']);
    owner = new Client({ connectionString: e.base.urlOwner });
    db = new Client({ connectionString: e.base.urlAdmin });
    await Promise.all([owner.connect(), db.connect()]);
  });
  afterAll(async () => {
    await owner.end();
    await db.end();
    await e.cerrar();
  });

  it('up y down repetibles', async () => {
    const antes = await esquema();
    expect(antes.resolver).toEqual([{ de: 'keyloop_acceso', definer: true, todos: false, app: true }]);
    expect(antes.forzadas).toEqual(TABLAS.map((t) => `${t} true true`));
    expect(antes.permisos.filter((p) => /pre_registro\.token_sha256/.test(p))).toEqual(['enlaces_pre_registro.token_sha256 keyloop_acceso SELECT', 'enlaces_pre_registro.token_sha256 keyloop_app INSERT']);
    await correr('up');
    expect(await esquema()).toEqual(antes);
    await correr('down');
    const abajo = await esquema();
    expect([abajo.resolver, abajo.forzadas, JSON.stringify(abajo).match(/origen'|tomado|terminado|enlace_registro|datos jsonb/g)]).toEqual([[], ['altas_en_espera true true', 'documentos_titular true true'], null]);
    expect(abajo.restricciones.filter((r) => r.includes('purgada_ck'))).toHaveLength(1);
    await correr('down');
    expect(await esquema()).toEqual(abajo);
    await correr('up');
    // Al volver a agregarse, las columnas quedan al final; por eso se compara ordenado.
    expect(await esquema()).toEqual(antes);
  });

  it('los candados de la base; con un pre-registro, `down` se niega con 55000 sin cambiar nada', async () => {
    const insertar = (columnas: string, valores: string) =>
      db.query(`INSERT INTO altas_en_espera (empresa_id, privada_id, creado_por, id, expira_en, tipo${columnas}) SELECT empresa_id, id, $2::uuid, gen_random_uuid(), now() + interval '48 hours'${valores} FROM privadas WHERE id = $1 RETURNING id`, [e.ids.privadas.norte, e.ids.usuarios['caja.norte']])
        .then((r) => r.rows[0].id as string, (x: { constraint: string }) => x.constraint);
    for (const [columnas, valores, candado] of [
      [', origen', ", 'proveedor', 'otro'", 'origen'], [', datos', ", 'proveedor', '{}'", 'residente'], [', terminado_en', ", 'proveedor', now()", 'residente'], [', origen', ", 'personal_especial', 'residente'", 'residente'],
      [', origen, terminado_en, tomado_en', ", 'proveedor', 'residente', now(), now()", 'toma'], [', origen, tomado_en, tomado_por, tomado_sesion', ", 'proveedor', 'residente', now(), $2::uuid, gen_random_uuid()", 'toma'],
      [', origen, datos, purgada_en', ", 'proveedor', 'residente', '{}', now()", 'purgada'],
    ]) expect([columnas, await insertar(columnas, valores)]).toEqual([columnas, `altas_en_espera_${candado}_ck`]);
    const id = await insertar(', origen, datos', ", 'proveedor', 'residente', '{}'");
    const enlace = (alta: string, letra: string, codigo: string | null) => db.query("INSERT INTO enlaces_pre_registro (empresa_id, privada_id, creado_por, alta_id, token_sha256, expira_en, codigo_huella, codigo_n) SELECT empresa_id, privada_id, creado_por, id, repeat($2, 64), expira_en, $3::text, CASE WHEN $3::text IS NULL THEN NULL ELSE 0 END FROM altas_en_espera WHERE id = $1", [alta, letra, codigo])
      .then(() => 'pasó', (x: { constraint: string }) => x.constraint);
    const otra = await insertar(', origen', ", 'proveedor', 'residente'");
    expect([await enlace(id, 'a', 'c'.repeat(64)), await enlace(id, 'b', null), await enlace(otra, 'd', 'c'.repeat(64)), await enlace(otra, 'e', 'f'.repeat(64))]).toEqual(['pasó', 'enlaces_pre_registro_vivo_uq', 'enlaces_pre_registro_codigo_uq', 'pasó']);
    const antes = await esquema();
    await expect(correr('down')).rejects.toMatchObject({ code: '55000' });
    expect(await esquema()).toEqual(antes);
  });
});
