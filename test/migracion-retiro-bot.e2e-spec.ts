import { Client } from 'pg';
import type { QueryRunner } from 'typeorm';
import { RetiroBot1797276700000 } from '../src/db/migraciones/1797276700000-retiro-bot';
import { TicketAutorSistema1797276800000 } from '../src/db/migraciones/1797276800000-ticket-autor-sistema';
import { PagosEnLinea1797276900000 } from '../src/db/migraciones/1797276900000-pagos-en-linea';
import { PagosTerminos1797277200000 } from '../src/db/migraciones/1797277200000-pagos-terminos';
import { PagosAlertas1797277300000 } from '../src/db/migraciones/1797277300000-pagos-alertas';
import { DevolucionesEnLinea1797277400000 } from '../src/db/migraciones/1797277400000-devoluciones-en-linea';
import { PagosSpei1797277600000 } from '../src/db/migraciones/1797277600000-pagos-spei';
import { DevolucionManual1797277800000 } from '../src/db/migraciones/1797277800000-devolucion-manual';
import { ConsentimientosWhatsapp1797281600000 } from '../src/db/migraciones/1797281600000-consentimientos-whatsapp';
import { comoAcceso } from '../src/db/sql-residente';
import { baseAislada, idsF1 } from './arnes';

/**
 * Retiro del bot (spec 022 cancelada, AC-R3): sobre una base con los objetos del bot creados como quedó dev, `up` los quita todos y deja
 * el esquema de antes de la 022; un segundo `up` no hace nada; con datos escritos desde el chat falla con 55000 y nada cambia.
 * Corre con el dueño (`keyloop_owner`) en una transacción, como `migrar.js`.
 */
describe('migración retiro del bot (spec 022 cancelada)', () => {
  let base: Awaited<ReturnType<typeof baseAislada>>;
  let db: Client;
  const qr = () => ({ query: (sql: string, params?: unknown[]) => db.query(sql, params).then((r) => r.rows) }) as unknown as QueryRunner;
  const migracion = new RetiroBot1797276700000();
  const enTransaccion = async (fn: () => Promise<void>) => {
    await db.query('BEGIN');
    try {
      await fn();
      await db.query('COMMIT');
    } catch (e) {
      await db.query('ROLLBACK');
      throw e;
    }
  };
  const uno = async (sql: string, params?: unknown[]) => (await db.query(sql, params)).rows[0];
  const checks = async () => (await db.query("SELECT conname AS c, pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE connamespace = 'public'::regnamespace AND conname IN ('avisos_whatsapp_origen_ck', 'bitacora_autor_sistema_ck') ORDER BY 1")).rows;
  const estado = async () => ({
    tablas: await uno("SELECT to_regclass('bot_entrantes')::text AS a, to_regclass('bot_conversaciones')::text AS b"),
    funciones: await uno("SELECT to_regprocedure('app_es_bot()')::text AS e, to_regprocedure('bot_titulares(text)')::text AS t"),
    columna: (await db.query("SELECT 1 FROM information_schema.columns WHERE table_name = 'privadas' AND column_name = 'bot_activo'")).rowCount,
    politica: (await db.query("SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'tags' AND policyname = 'acceso_bot'")).rowCount,
    accesoLeeTags: (await uno("SELECT has_table_privilege('keyloop_acceso', 'tags', 'SELECT') AS x")).x as boolean,
    checks: await checks(),
    politicasTags: (await db.query("SELECT policyname AS p FROM pg_policies WHERE schemaname = 'public' AND tablename = 'tags' ORDER BY 1")).rows.map((r) => r.p as string),
    migracion: (await db.query("SELECT 1 FROM migrations WHERE name = 'BotWhatsapp1797276600000'")).rowCount,
  });
  let antesDeLa022: Awaited<ReturnType<typeof estado>>;

  /** Lo que dejó en dev la migración del bot (`BotWhatsapp1797276600000`, ya borrada del código), en SQL crudo. */
  const crearObjetosDelBot = () => enTransaccion(async () => {
    await db.query('ALTER TABLE privadas ADD COLUMN bot_activo boolean NOT NULL DEFAULT false');
    await db.query("CREATE FUNCTION app_es_bot() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT COALESCE(current_setting('app.rol', true) = 'bot', false) $$");
    await db.query("CREATE TABLE bot_entrantes (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), wamid text NOT NULL UNIQUE, celular text NOT NULL, tipo text NOT NULL, opcion text, recibido_en timestamptz NOT NULL DEFAULT now(), error boolean NOT NULL DEFAULT false)");
    await db.query("CREATE TABLE bot_conversaciones (celular text PRIMARY KEY, estado text NOT NULL DEFAULT 'inicio', contexto jsonb NOT NULL DEFAULT '{}')");
    // Dev pudo recibir mensajes: el retiro los tira con la tabla (se escribe antes de FORCE: la política es solo de keyloop_app).
    await db.query("INSERT INTO bot_entrantes (wamid, celular, tipo) VALUES ('wamid.dev', '8710000001', 'texto')");
    for (const t of ['bot_entrantes', 'bot_conversaciones']) {
      await db.query(`ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY`);
      await db.query(`ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`);
      await db.query(`CREATE POLICY bot ON ${t} TO keyloop_app USING (app_es_bot()) WITH CHECK (app_es_bot())`);
      await db.query(`GRANT SELECT, INSERT, UPDATE ON ${t} TO keyloop_app`);
    }
    await db.query('ALTER TABLE avisos_whatsapp DROP CONSTRAINT avisos_whatsapp_origen_ck');
    await db.query("ALTER TABLE avisos_whatsapp ADD CONSTRAINT avisos_whatsapp_origen_ck CHECK (origen IN ('caja', 'portal', 'whatsapp'))");
    await db.query('ALTER TABLE bitacora DROP CONSTRAINT bitacora_autor_sistema_ck');
    await db.query("ALTER TABLE bitacora ADD CONSTRAINT bitacora_autor_sistema_ck CHECK (autor_sistema IS NULL OR autor_sistema IN ('migracion', 'recordatorios', 'whatsapp'))");
    await db.query('GRANT SELECT ON tags TO keyloop_acceso');
    await db.query('CREATE POLICY acceso_bot ON tags FOR SELECT TO keyloop_acceso USING (true)');
    await comoAcceso(qr(), async () => {
      await db.query("CREATE FUNCTION bot_titulares(p_celular text) RETURNS SETOF uuid LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$ BEGIN RETURN QUERY SELECT id FROM tags WHERE false; END $$");
    });
    await db.query('REVOKE ALL ON FUNCTION bot_titulares(text) FROM PUBLIC');
    await db.query('GRANT EXECUTE ON FUNCTION bot_titulares(text) TO keyloop_app');
    await db.query("INSERT INTO migrations (timestamp, name) VALUES (1797276600000, 'BotWhatsapp1797276600000')");
  });

  beforeAll(async () => {
    base = await baseAislada();
    db = new Client({ connectionString: base.urlOwner });
    await db.connect();
    // La plantilla ya trae las migraciones siguientes (spec 020 F2, T-1 y T-2; la T-1 agrega 'pasarela' a `bitacora_autor_sistema_ck` y la
    // T-2 pone políticas sobre `autor_sistema`): se revierten, en orden inverso, para probar el retiro sobre el esquema de su momento (en
    // dev y producción corre antes que ellas).
    // T-2b: la política de `pagos_terminos_aceptaciones` usa `app_es_pasarela()`, que borra el `down` de la T-2: se revierte antes.
    // T-4: su trigger usa `tickets.autor_sistema` y sus alertas apuntan a `pagos_en_linea`: se revierte antes que todas.
    // T-0 019: las devoluciones a la tarjeta apuntan a `pagos_en_linea` y usan `app_es_pasarela()`: antes todavía.
    // Spec 025: SPEI vive en `pagos_en_linea` y `tickets`: antes que todas; la devolución manual (T-3) usa su `medio`: antes todavía.
    // SCRUM-85: su trigger sobre `avisos_whatsapp` no admite el origen `whatsapp` del bot.
    await enTransaccion(() => new ConsentimientosWhatsapp1797281600000().down(qr()));
    await enTransaccion(() => new DevolucionManual1797277800000().down(qr()));
    await enTransaccion(() => new PagosSpei1797277600000().down(qr()));
    await enTransaccion(() => new DevolucionesEnLinea1797277400000().down(qr()));
    await enTransaccion(() => new PagosAlertas1797277300000().down(qr()));
    await enTransaccion(() => new PagosTerminos1797277200000().down(qr()));
    await enTransaccion(() => new PagosEnLinea1797276900000().down(qr()));
    await enTransaccion(() => new TicketAutorSistema1797276800000().down(qr()));
    antesDeLa022 = await estado();
  });
  afterAll(async () => {
    await db?.end();
    await base?.destruir();
  });

  it('en una base sin bot (producción, bases nuevas) no cambia nada', async () => {
    expect(antesDeLa022).toEqual({
      tablas: { a: null, b: null },
      funciones: { e: null, t: null },
      columna: 0,
      politica: 0,
      accesoLeeTags: false,
      checks: [
        { c: 'avisos_whatsapp_origen_ck', d: "CHECK ((origen = ANY (ARRAY['caja'::text, 'portal'::text])))" },
        { c: 'bitacora_autor_sistema_ck', d: "CHECK (((autor_sistema IS NULL) OR (autor_sistema = ANY (ARRAY['migracion'::text, 'recordatorios'::text]))))" },
      ],
      // Las residente_* de tags siguen ahí; el retiro solo quita acceso_bot (los demás casos comparan la lista completa).
      politicasTags: expect.arrayContaining(['residente_delete', 'residente_insert', 'residente_select', 'residente_update']),
      migracion: 0,
    });
    expect(antesDeLa022.politicasTags).not.toContain('acceso_bot');
    await enTransaccion(() => migracion.up(qr()));
    expect(await estado()).toEqual(antesDeLa022);
  });

  it('(a) con los objetos del bot como quedó dev, up los quita todos y deja el esquema de antes de la 022; (b) otro up no hace nada', async () => {
    await crearObjetosDelBot();
    expect(await estado()).toMatchObject({ tablas: { a: 'bot_entrantes', b: 'bot_conversaciones' }, funciones: { e: 'app_es_bot()', t: 'bot_titulares(text)' }, columna: 1, politica: 1, accesoLeeTags: true, migracion: 1 });
    await enTransaccion(() => migracion.up(qr()));
    expect(await estado()).toEqual(antesDeLa022);
    await enTransaccion(() => migracion.up(qr()));
    expect(await estado()).toEqual(antesDeLa022);
  });

  it('(c) con un consentimiento o una bitácora escritos desde el chat falla con 55000 y nada cambia', async () => {
    const { empresas, privadas, titulares } = idsF1();
    await crearObjetosDelBot();
    const conBot = await estado();
    await enTransaccion(async () => {
      await db.query('ALTER TABLE avisos_whatsapp NO FORCE ROW LEVEL SECURITY');
      await db.query("INSERT INTO avisos_whatsapp (empresa_id, privada_id, titular_id, celular, acepta, origen) VALUES ($1, $2, $3, '8710000001', false, 'whatsapp')", [empresas.innovaccess, privadas.norte, titulares.maria]);
      await db.query('ALTER TABLE avisos_whatsapp FORCE ROW LEVEL SECURITY');
    });
    await expect(enTransaccion(() => migracion.up(qr()))).rejects.toMatchObject({ code: '55000' });
    expect(await estado()).toEqual(conBot);
    expect((await uno("SELECT relforcerowsecurity AS f FROM pg_class WHERE relname = 'avisos_whatsapp'")).f).toBe(true);

    // Sin el consentimiento, la bitácora del chat también la detiene.
    await enTransaccion(async () => {
      await db.query('ALTER TABLE avisos_whatsapp NO FORCE ROW LEVEL SECURITY');
      await db.query("DELETE FROM avisos_whatsapp WHERE origen = 'whatsapp'");
      await db.query('ALTER TABLE avisos_whatsapp FORCE ROW LEVEL SECURITY');
      await db.query('ALTER TABLE bitacora NO FORCE ROW LEVEL SECURITY');
      await db.query("INSERT INTO bitacora (empresa_id, privada_id, autor_sistema, entidad, entidad_id, accion) VALUES ($1, $2, 'whatsapp', 'titular', $3, 'avisos_whatsapp')", [empresas.innovaccess, privadas.norte, titulares.maria]);
      await db.query('ALTER TABLE bitacora FORCE ROW LEVEL SECURITY');
    });
    await expect(enTransaccion(() => migracion.up(qr()))).rejects.toMatchObject({ code: '55000' });
    expect(await estado()).toEqual(conBot);
  });
});
