import { Client } from 'pg';
import type { QueryRunner } from 'typeorm';
import { BotWhatsapp1797276600000 } from '../src/db/migraciones/1797276600000-bot-whatsapp';
import { baseAislada, idsF1 } from './arnes';

/** Spec 022 (T-1): tablas del bot con RLS completa y sin DELETE, CHECKs ampliados, `bot_titulares`; idempotente y `down` con candado. */
describe('migración bot de WhatsApp (spec 022, T-1)', () => {
  let base: Awaited<ReturnType<typeof baseAislada>>;
  let db: Client;
  const qr = () => ({ query: (sql: string, params?: unknown[]) => db.query(sql, params) }) as unknown as QueryRunner;
  const migracion = new BotWhatsapp1797276600000();
  const TABLAS = ['bot_conversaciones', 'bot_entrantes'];

  beforeAll(async () => {
    base = await baseAislada();
    db = new Client({ connectionString: base.urlAdmin });
    await db.connect();
  });
  afterAll(async () => {
    await db?.end();
    await base?.destruir();
  });

  it('up: RLS ENABLE + FORCE, una política solo para el rol bot y las 4 residente_* cerradas, GRANT sin DELETE; up otra vez no falla', async () => {
    await migracion.up(qr());
    const rls = (await db.query('SELECT relname AS t, relrowsecurity AS e, relforcerowsecurity AS f FROM pg_class WHERE relname = ANY($1) ORDER BY 1', [TABLAS])).rows;
    expect(rls).toEqual(TABLAS.map((t) => ({ t, e: true, f: true })));
    const politicas = (await db.query("SELECT tablename AS t, policyname AS p, qual, with_check AS w FROM pg_policies WHERE tablename = ANY($1) AND permissive = 'PERMISSIVE' ORDER BY 1", [TABLAS])).rows;
    expect(politicas).toEqual(TABLAS.map((t) => ({ t, p: 'bot', qual: 'app_es_bot()', w: 'app_es_bot()' })));
    const restrictivas = (await db.query("SELECT tablename AS t, string_agg(policyname, ',' ORDER BY policyname) AS p FROM pg_policies WHERE tablename = ANY($1) AND permissive = 'RESTRICTIVE' GROUP BY 1 ORDER BY 1", [TABLAS])).rows;
    expect(restrictivas).toEqual(TABLAS.map((t) => ({ t, p: 'residente_delete,residente_insert,residente_select,residente_update' })));
    const permisos = (await db.query(
      "SELECT table_name AS t, string_agg(privilege_type, ',' ORDER BY privilege_type) AS p FROM information_schema.role_table_grants WHERE grantee = 'keyloop_app' AND table_name = ANY($1) GROUP BY 1 ORDER BY 1",
      [TABLAS],
    )).rows;
    expect(permisos).toEqual(TABLAS.map((t) => ({ t, p: 'INSERT,SELECT,UPDATE' })));
    expect((await db.query("SELECT column_default AS d FROM information_schema.columns WHERE table_name = 'privadas' AND column_name = 'bot_activo'")).rows).toEqual([{ d: 'false' }]);
  });

  it('wamid único; CHECKs de celular, tipo y estado; origen y autor whatsapp admitidos', async () => {
    await db.query("SET app.rol = 'bot'");
    try {
      await db.query("INSERT INTO bot_entrantes (wamid, celular, tipo) VALUES ('w-mig', '8710000001', 'texto')");
      expect((await db.query("SELECT error FROM bot_entrantes WHERE wamid = 'w-mig'")).rows).toEqual([{ error: false }]);
      await expect(db.query("INSERT INTO bot_entrantes (wamid, celular, tipo) VALUES ('w-mig', '8710000001', 'texto')")).rejects.toMatchObject({ code: '23505', constraint: 'bot_entrantes_wamid_uq' });
      await expect(db.query("INSERT INTO bot_entrantes (wamid, celular, tipo) VALUES ('w2', '52871000000', 'texto')")).rejects.toMatchObject({ code: '23514' });
      await expect(db.query("INSERT INTO bot_entrantes (wamid, celular, tipo) VALUES ('w3', '8710000001', 'audio')")).rejects.toMatchObject({ code: '23514' });
      await expect(db.query("INSERT INTO bot_conversaciones (celular, estado) VALUES ('8710000001', 'pagando')")).rejects.toMatchObject({ code: '23514' });
    } finally {
      await db.query('RESET app.rol');
    }
    const def = async (c: string) => (await db.query('SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname = $1', [c])).rows[0].d as string;
    expect(await def('avisos_whatsapp_origen_ck')).toContain("'whatsapp'");
    expect(await def('bitacora_autor_sistema_ck')).toContain("'whatsapp'");
  });

  it('bot_titulares: solo para el rol bot; los titulares residentes del celular con bot_activo, modalidad, TAGs y avisos de su privada; keyloop_app la ejecuta, PUBLIC no', async () => {
    const { titulares, privadas } = idsF1();
    await db.query('UPDATE privadas SET bot_activo = true WHERE id = $1', [privadas.norte]);
    // N2: sin el rol bot no devuelve nada.
    expect((await db.query("SELECT count(*)::int AS n FROM bot_titulares('8710000001')")).rows[0].n).toBe(0);
    await db.query("SET app.rol = 'bot'");
    try {
      // Los TAGs cancelados no cuentan (la modalidad por casa la prueba bot-whatsapp.e2e-spec).
      const noCancelados = (await db.query("SELECT count(*)::int AS n FROM tags WHERE titular_id = $1 AND estado_admin <> 'cancelado'", [titulares.maria])).rows[0].n;
      expect((await db.query("SELECT titular_id, privada_id, bot_activo, modalidad_cobro, n_tags, avisos_activos FROM bot_titulares('8710000001')")).rows).toEqual([
        { titular_id: titulares.maria, privada_id: privadas.norte, bot_activo: true, modalidad_cobro: 'por_tag', n_tags: noCancelados, avisos_activos: false },
      ]);
      expect(noCancelados).toBeGreaterThan(0);
      await db.query("UPDATE tags SET estado_admin = 'cancelado' WHERE titular_id = $1 AND numero = '10000001'", [titulares.maria]);
      await db.query('UPDATE privadas SET bot_activo = false, recordatorios_activos = true WHERE id = $1', [privadas.norte]);
      expect((await db.query("SELECT bot_activo, n_tags, avisos_activos FROM bot_titulares('8710000001')")).rows).toEqual([{ bot_activo: false, n_tags: noCancelados - 1, avisos_activos: true }]);
      expect((await db.query("SELECT count(*)::int AS n FROM bot_titulares('8719999999')")).rows[0].n).toBe(0);
    } finally {
      await db.query('RESET app.rol');
    }
    // keyloop_acceso (dueño de la función) solo lee tags.
    expect((await db.query("SELECT string_agg(privilege_type, ',') AS p FROM information_schema.role_table_grants WHERE grantee = 'keyloop_acceso' AND table_name = 'tags'")).rows[0].p).toBe('SELECT');
    expect((await db.query("SELECT cmd, qual FROM pg_policies WHERE tablename = 'tags' AND policyname = 'acceso_bot'")).rows).toEqual([{ cmd: 'SELECT', qual: 'true' }]);
    expect((await db.query("SELECT has_function_privilege('keyloop_app', 'bot_titulares(text)', 'EXECUTE') AS x")).rows[0].x).toBe(true);
    expect((await db.query("SELECT count(*)::int AS n FROM pg_proc p, aclexplode(p.proacl) a WHERE p.oid = 'bot_titulares(text)'::regprocedure AND a.grantee = 0")).rows[0].n).toBe(0);
  });

  it('down se niega si el bot ya recibió mensajes; sin ellos, down → down → up', async () => {
    await expect(migracion.down(qr())).rejects.toMatchObject({ code: '55000' });
    expect((await db.query("SELECT to_regclass('bot_entrantes') AS t")).rows[0].t).toBe('bot_entrantes');
    await db.query('ALTER TABLE bot_entrantes NO FORCE ROW LEVEL SECURITY');
    await db.query('TRUNCATE bot_entrantes');
    await db.query('ALTER TABLE bot_entrantes FORCE ROW LEVEL SECURITY');
    await migracion.down(qr());
    await migracion.down(qr());
    expect((await db.query("SELECT to_regclass('bot_entrantes') AS a, to_regclass('bot_conversaciones') AS b, to_regprocedure('bot_titulares(text)') AS f")).rows).toEqual([{ a: null, b: null, f: null }]);
    expect((await db.query("SELECT 1 FROM information_schema.columns WHERE table_name = 'privadas' AND column_name = 'bot_activo'")).rowCount).toBe(0);
    expect((await db.query("SELECT count(*)::int AS n FROM information_schema.role_table_grants WHERE grantee = 'keyloop_acceso' AND table_name = 'tags'")).rows[0].n).toBe(0);
    expect((await db.query("SELECT count(*)::int AS n FROM pg_policies WHERE tablename = 'tags' AND policyname = 'acceso_bot'")).rows[0].n).toBe(0);
    await migracion.up(qr());
    expect((await db.query("SELECT to_regprocedure('bot_titulares(text)') AS f")).rows[0].f).toBe('bot_titulares(text)');
  });
});
