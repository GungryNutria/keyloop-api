import { Client } from 'pg';
import type { QueryRunner } from 'typeorm';
import { EnlacesFirma1797279800000 } from '../src/db/migraciones/1797279800000-enlaces-firma';
import { FirmasEnAlta1797280700000 } from '../src/db/migraciones/1797280700000-firmas-en-alta';
import { crearDs, escenarioHttp, probar } from './arnes';

/** Spec 045 (G5): los códigos para firmar en el celular. La app no puede leer la huella de un token ni alargar su vida. Corre con el dueño. */
describe('migración enlaces de firma (spec 045, G5)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let owner: Client;
  let db: Client;
  const qr = () => ({ query: (sql: string, params?: unknown[]) => owner.query(sql, params) }) as unknown as QueryRunner;
  const migracion = new EnlacesFirma1797279800000();
  /** Como `migrar.js`: cada migración en su transacción. */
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
  const esquema = async () => ({
    tabla: (await db.query("SELECT c.relforcerowsecurity AS forzada, (SELECT count(*)::int FROM pg_policies p WHERE p.tablename = 'enlaces_firma') AS politicas FROM pg_class c WHERE c.relname = 'enlaces_firma'")).rows,
    restricciones: (await db.query("SELECT conrelid::regclass::text || ' ' || conname || ' ' || pg_get_constraintdef(oid) AS c FROM pg_constraint WHERE conrelid::regclass::text IN ('enlaces_firma', 'firmas_titular') ORDER BY 1")).rows.map((r) => r.c),
    indices: (await db.query("SELECT indexname AS i FROM pg_indexes WHERE tablename IN ('enlaces_firma', 'firmas_titular') ORDER BY 1")).rows.map((r) => r.i),
    columnas: (await db.query("SELECT column_name AS c FROM information_schema.columns WHERE table_name = 'firmas_titular' ORDER BY 1")).rows.map((r) => r.c),
    funcion: (await db.query("SELECT pg_get_userbyid(proowner) AS de, prosecdef AS definer, has_function_privilege('keyloop_app', oid, 'EXECUTE') AS app, has_function_privilege('public', oid, 'EXECUTE') AS todos FROM pg_proc WHERE proname = 'enlace_firma_resolver'")).rows,
    contrasena: (await db.query("SELECT pg_get_userbyid(proowner) AS de, prosecdef AS definer, has_function_privilege('public', oid, 'EXECUTE') AS todos, prosrc LIKE '%enlaces_firma%' AS cancela FROM pg_proc WHERE proname = 'acceso_cambiar_contrasena'")).rows,
  });
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo']);
    owner = new Client({ connectionString: e.base.urlOwner });
    db = new Client({ connectionString: e.base.urlAdmin });
    await owner.connect();
    await db.connect();
    // La que sigue cambia esta tabla y su función: primero se quita, como al revertir de verdad.
    await owner.query('BEGIN');
    await new FirmasEnAlta1797280700000().down(qr());
    await owner.query('COMMIT');
  });
  afterAll(async () => {
    await owner.end();
    await db.end();
    await e.cerrar();
  });

  it('up y down repetibles', async () => {
    const antes = await esquema();
    expect([antes.tabla, antes.funcion]).toEqual([[{ forzada: true, politicas: 7 }], [{ de: 'keyloop_acceso', definer: true, app: true, todos: false }]]);
    await correr('up');
    expect(await esquema()).toEqual(antes);
    await correr('down');
    await correr('down');
    expect(await esquema()).toMatchObject({ tabla: [], funcion: [], contrasena: [{ de: 'keyloop_acceso', definer: true, todos: false, cancela: false }], columnas: expect.not.arrayContaining(['enlace_id', 'ip', 'navegador']) });
    await correr('up');
    expect(await esquema()).toEqual(antes);
  });

  it('la app no lee la huella de un token, no cambia su dueño ni su vida y no lo borra; uno vivo por titular y 30 minutos a lo más', async () => {
    const ds = crearDs(e.base.urlApp, 1);
    await ds.initialize();
    const [{ empresa_id: empresaId }] = (await db.query('SELECT empresa_id FROM privadas WHERE id = $1', [e.ids.privadas.norte])).rows;
    const ctx = { empresaId, privadas: [e.ids.privadas.norte], privadaId: e.ids.privadas.norte, rol: 'cajero' as const };
    const insertar = (huella: string, vida: string) => `INSERT INTO enlaces_firma (empresa_id, privada_id, titular_id, creado_por, token_sha256, expira_en) VALUES ('${empresaId}', '${e.ids.privadas.norte}', '${e.ids.titulares.ana}', '${e.ids.usuarios['caja.norte']}', '${huella}', now() + interval '${vida}')`;
    const codigo = (sql: string) => probar(ds, ctx, (m) => m.query(sql)).then(() => null, (x: { code: string }) => x.code);
    try {
      for (const sql of [
        'SELECT token_sha256 FROM enlaces_firma', 'SELECT * FROM enlaces_firma', "UPDATE enlaces_firma SET expira_en = now() + interval '1 day'", "UPDATE enlaces_firma SET token_sha256 = repeat('a', 64)",
        `UPDATE enlaces_firma SET titular_id = '${e.ids.titulares.jose}'`, 'DELETE FROM enlaces_firma',
      ]) expect([sql, await codigo(sql)]).toEqual([sql, '42501']);
      expect([await codigo(insertar('a'.repeat(64), '31 minutes')), await codigo(insertar('un token en claro', '30 minutes')), await codigo(insertar('b'.repeat(64), '30 minutes'))]).toEqual(['23514', '23514', null]);
      expect(await codigo(`${insertar('c'.repeat(64), '30 minutes')}; ${insertar('d'.repeat(64), '30 minutes')}`)).toBe('23505');
    } finally {
      await ds.destroy();
    }
  });

  it('una firma en el celular lleva su código y su IP, y las demás no; con alguna, down se niega con 55000 sin cambiar nada', async () => {
    const quien = [e.ids.privadas.norte, e.ids.usuarios['admin.demo'], e.ids.titulares.jose];
    const [{ id: enlace }] = (await db.query("INSERT INTO enlaces_firma (empresa_id, privada_id, creado_por, titular_id, token_sha256, expira_en) SELECT empresa_id, id, $2, $3, repeat('e', 64), now() + interval '30 minutes' FROM privadas WHERE id = $1 RETURNING id", quien)).rows;
    let n = 0;
    const firma = async (medio: string, enlaceId: string | null, ip: string | null) => {
      const [{ id }] = (await db.query("INSERT INTO documentos_titular (empresa_id, privada_id, creado_por, titular_id, clase, estado, clave, huella, origen, bytes, activo_en) SELECT empresa_id, id, $2, $3, 'reglamento', 'activo', 'k-' || $4::int, 'h', 'firma', 10, now() FROM privadas WHERE id = $1 RETURNING id", [...quien, ++n])).rows;
      return db.query(
        `INSERT INTO firmas_titular (empresa_id, privada_id, creado_por, titular_id, clase, tipo_persona, version, huella_original, huella_texto, datos_privada, documento_id, medio, atendio_por, firmado_en, huella_firmado, trazo, impreso, enlace_id, ip)
         SELECT empresa_id, id, $2::uuid, $3, 'reglamento', 'residente', $4::int::text, 'h', 'h', '{}', $5, $6, $2::uuid, now(), 'h', '{}', '{}', $7, $8 FROM privadas WHERE id = $1`, [...quien, n, id, medio, enlaceId, ip],
      ).then(() => null, (x: { constraint: string }) => x.constraint);
    };
    expect([await firma('celular', null, '203.0.113.1'), await firma('celular', enlace, null), await firma('caja', enlace, null), await firma('caja', null, '203.0.113.1')]).toEqual(Array(4).fill('firmas_titular_celular_ck'));
    expect([await firma('caja', null, null), await firma('celular', enlace, '203.0.113.1')]).toEqual([null, null]);
    const antes = await esquema();
    await expect(correr('down')).rejects.toMatchObject({ code: '55000' });
    expect(await esquema()).toEqual(antes);
  });
});
