import { MigrationInterface, QueryRunner } from 'typeorm';
import { comoAcceso } from '../sql-residente';

/**
 * Retiro del bot de WhatsApp (spec 022, cancelada por el Chief el 2026-12-19). Escrita a mano e idempotente.
 * La migración del bot (`BotWhatsapp1797276600000`) se borró del código: solo corrió en dev, nunca en producción. Esta deja el esquema
 * como estaba antes de ella; donde el bot nunca existió (producción, bases nuevas) no hace nada: cada paso solo actúa si encuentra el
 * objeto del bot.
 * - Precondición: si hay consentimientos (`avisos_whatsapp.origen`) o bitácora (`autor_sistema`) escritos desde el chat, falla con 55000
 *   en vez de inventar otro origen. Solo se revisa la tabla cuyo CHECK todavía admite `'whatsapp'` (si no, no puede haber filas).
 * - Quita `bot_titulares`, la política `acceso_bot` y el SELECT de `keyloop_acceso` sobre `tags` (antes de la 022 no lo tenía).
 * - Regresa los CHECK de `avisos_whatsapp.origen` y `bitacora.autor_sistema` al texto de `1797276300000-recordatorios`.
 * - Tira `bot_conversaciones`, `bot_entrantes` (con sus políticas), `app_es_bot()` y `privadas.bot_activo`.
 * - Borra la fila `BotWhatsapp1797276600000` de `migrations` para que el historial de dev quede igual al de producción.
 */
export class RetiroBot1797276700000 implements MigrationInterface {
  name = 'RetiroBot1797276700000';

  public async up(q: QueryRunner): Promise<void> {
    // Con FORCE el dueño no ve filas: se quita para comprobar, en el mismo DO (si falla, se revierte con él).
    await q.query(`DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM pg_constraint WHERE connamespace = 'public'::regnamespace AND conname = 'avisos_whatsapp_origen_ck' AND pg_get_constraintdef(oid) LIKE '%whatsapp%') THEN
        EXECUTE 'ALTER TABLE avisos_whatsapp NO FORCE ROW LEVEL SECURITY';
        IF EXISTS (SELECT 1 FROM avisos_whatsapp WHERE origen = 'whatsapp') THEN
          RAISE EXCEPTION 'Hay consentimientos registrados desde el chat del bot: no se retira el bot' USING ERRCODE = '55000';
        END IF;
        EXECUTE 'ALTER TABLE avisos_whatsapp FORCE ROW LEVEL SECURITY';
      END IF;
      IF EXISTS (SELECT 1 FROM pg_constraint WHERE connamespace = 'public'::regnamespace AND conname = 'bitacora_autor_sistema_ck' AND pg_get_constraintdef(oid) LIKE '%whatsapp%') THEN
        EXECUTE 'ALTER TABLE bitacora NO FORCE ROW LEVEL SECURITY';
        IF EXISTS (SELECT 1 FROM bitacora WHERE autor_sistema = 'whatsapp') THEN
          RAISE EXCEPTION 'Hay bitácora escrita desde el chat del bot: no se retira el bot' USING ERRCODE = '55000';
        END IF;
        EXECUTE 'ALTER TABLE bitacora FORCE ROW LEVEL SECURITY';
      END IF;
    END $$`);

    const [{ funcion }]: { funcion: string | null }[] = await q.query("SELECT to_regprocedure('bot_titulares(text)')::text AS funcion");
    if (funcion) await comoAcceso(q, async () => {
      await q.query('DROP FUNCTION IF EXISTS bot_titulares(text)');
    });
    const politica: unknown[] = await q.query("SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'tags' AND policyname = 'acceso_bot'");
    if (politica.length > 0) {
      await q.query('DROP POLICY IF EXISTS acceso_bot ON tags');
      await q.query('REVOKE SELECT ON tags FROM keyloop_acceso');
    }

    await q.query(`DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM pg_constraint WHERE connamespace = 'public'::regnamespace AND conname = 'avisos_whatsapp_origen_ck' AND pg_get_constraintdef(oid) LIKE '%whatsapp%') THEN
        ALTER TABLE avisos_whatsapp DROP CONSTRAINT avisos_whatsapp_origen_ck;
        ALTER TABLE avisos_whatsapp ADD CONSTRAINT avisos_whatsapp_origen_ck CHECK (origen IN ('caja', 'portal'));
      END IF;
      IF EXISTS (SELECT 1 FROM pg_constraint WHERE connamespace = 'public'::regnamespace AND conname = 'bitacora_autor_sistema_ck' AND pg_get_constraintdef(oid) LIKE '%whatsapp%') THEN
        ALTER TABLE bitacora DROP CONSTRAINT bitacora_autor_sistema_ck;
        ALTER TABLE bitacora ADD CONSTRAINT bitacora_autor_sistema_ck CHECK (autor_sistema IS NULL OR autor_sistema IN ('migracion', 'recordatorios'));
      END IF;
    END $$`);

    await q.query('DROP TABLE IF EXISTS bot_conversaciones');
    await q.query('DROP TABLE IF EXISTS bot_entrantes');
    await q.query('DROP FUNCTION IF EXISTS app_es_bot()');
    // Solo si existe: aun con IF EXISTS, el ALTER TABLE toma ACCESS EXCLUSIVE sobre privadas (en producción no debe tocarla).
    await q.query(`DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'privadas' AND column_name = 'bot_activo') THEN
        ALTER TABLE privadas DROP COLUMN bot_activo;
      END IF;
    END $$`);
    await q.query("DELETE FROM migrations WHERE name = 'BotWhatsapp1797276600000'");
  }

  /** No hace nada: la spec 022 se canceló y no hay bot que restaurar (su migración ya no está en el código). */
  public async down(): Promise<void> {}
}
