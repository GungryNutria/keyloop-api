import { MigrationInterface, QueryRunner } from 'typeorm';
import { comoAcceso, definer } from '../sql-residente';

/**
 * Bot de WhatsApp (spec 022, T-1). Escrita a mano e idempotente; `down` es simétrico y se niega si el bot ya dejó datos.
 * - `privadas.bot_activo` (apagado por omisión; piloto en una privada, Q11). `copiar_configuracion` no se toca: una privada nueva
 *   arranca sin bot.
 * - `app_es_bot()`: el rol de contexto `bot` (`BotDb`). Las dos tablas del bot son por celular, no por privada (un celular puede ser
 *   titular en varias): su política `bot` deja pasar solo al rol `bot` (más las 4
 *   restrictivas `residente_*` cerradas, RK-R2); ni el panel ni el residente ven nada.
 * - `bot_entrantes`: un renglón por mensaje recibido de Meta (UNIQUE `wamid`: un reenvío de n8n o de Meta no se procesa dos veces).
 *   Sin el cuerpo del mensaje: solo el tipo y, si fue un botón o una lista, el id de la opción.
 * - `bot_conversaciones`: el estado de la conversación por celular (`FOR UPDATE` al procesar), con `version`, `expira_en`, el último
 *   entrante y el límite de mensajes (ventana de 10 min y silencio).
 * - `bot_entrantes.error`: el mensaje falló sin remedio (no transitorio): se guarda marcado para que Meta no lo reintente sin fin.
 * - `bot_titulares(celular)`: SECURITY DEFINER de `keyloop_acceso` sobre `residente_titulares`; solo contesta al rol `bot`. Por titular:
 *   `bot_activo`, `modalidad_cobro` y `recordatorios_activos` de su privada y cuántos TAGs no cancelados tiene ("Elegir casa", guion b02).
 *   Para contarlos, `keyloop_acceso` lee `tags` (SELECT y su política `acceso_bot`, solo lectura).
 * - `avisos_whatsapp.origen` y `bitacora.autor_sistema` admiten `'whatsapp'` (BAJA y ALTA desde el chat).
 * - Las dos tablas: RLS `ENABLE` + `FORCE` y `GRANT SELECT, INSERT, UPDATE` (sin DELETE).
 */
const TABLAS = ['bot_entrantes', 'bot_conversaciones'];
const ESTADOS = ['inicio', 'elegir_titular', 'menu', 'con_oficina'];
const FIRMA = 'bot_titulares(text)';
const NADA = 'NOT app_es_residente()';
const lista = (xs: string[]) => xs.map((x) => `'${x}'`).join(', ');

export class BotWhatsapp1797276600000 implements MigrationInterface {
  name = 'BotWhatsapp1797276600000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query('ALTER TABLE privadas ADD COLUMN IF NOT EXISTS bot_activo boolean NOT NULL DEFAULT false');
    await q.query("CREATE OR REPLACE FUNCTION app_es_bot() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT COALESCE(current_setting('app.rol', true) = 'bot', false) $$");

    await q.query(`CREATE TABLE IF NOT EXISTS bot_entrantes (
      id uuid NOT NULL DEFAULT gen_random_uuid(), wamid text NOT NULL, celular text NOT NULL, tipo text NOT NULL, opcion text,
      recibido_en timestamptz NOT NULL DEFAULT now(), error boolean NOT NULL DEFAULT false,
      CONSTRAINT bot_entrantes_pk PRIMARY KEY (id),
      CONSTRAINT bot_entrantes_wamid_uq UNIQUE (wamid),
      CONSTRAINT bot_entrantes_celular_ck CHECK (celular ~ '^[0-9]{10}$'),
      CONSTRAINT bot_entrantes_tipo_ck CHECK (tipo IN ('texto', 'opcion', 'otro')),
      CONSTRAINT bot_entrantes_opcion_ck CHECK (opcion IS NULL OR length(opcion) <= 256))`);
    await q.query('CREATE INDEX IF NOT EXISTS bot_entrantes_celular ON bot_entrantes (celular, recibido_en)');

    await q.query(`CREATE TABLE IF NOT EXISTS bot_conversaciones (
      celular text NOT NULL, estado text NOT NULL DEFAULT 'inicio', contexto jsonb NOT NULL DEFAULT '{}', expira_en timestamptz,
      version integer NOT NULL DEFAULT 1, ultimo_entrante_en timestamptz,
      ventana_inicio timestamptz, entrantes_ventana integer NOT NULL DEFAULT 0, silenciado_hasta timestamptz,
      creado_en timestamptz NOT NULL DEFAULT now(), actualizado_en timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT bot_conversaciones_pk PRIMARY KEY (celular),
      CONSTRAINT bot_conversaciones_celular_ck CHECK (celular ~ '^[0-9]{10}$'),
      CONSTRAINT bot_conversaciones_estado_ck CHECK (estado IN (${lista(ESTADOS)})),
      CONSTRAINT bot_conversaciones_version_ck CHECK (version >= 1),
      CONSTRAINT bot_conversaciones_entrantes_ck CHECK (entrantes_ventana >= 0))`);

    for (const t of TABLAS) {
      await q.query(`ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY`);
      await q.query(`ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`);
      await q.query(`DROP POLICY IF EXISTS bot ON ${t}`);
      await q.query(`CREATE POLICY bot ON ${t} TO keyloop_app USING (app_es_bot()) WITH CHECK (app_es_bot())`);
      // RK-R2: toda tabla con RLS lleva las 4 restrictivas `residente_*`; aquí el residente no lee ni escribe nada.
      for (const p of ['select', 'insert', 'update', 'delete']) await q.query(`DROP POLICY IF EXISTS residente_${p} ON ${t}`);
      await q.query(`CREATE POLICY residente_select ON ${t} AS RESTRICTIVE FOR SELECT TO keyloop_app USING (${NADA})`);
      await q.query(`CREATE POLICY residente_insert ON ${t} AS RESTRICTIVE FOR INSERT TO keyloop_app WITH CHECK (${NADA})`);
      await q.query(`CREATE POLICY residente_update ON ${t} AS RESTRICTIVE FOR UPDATE TO keyloop_app USING (${NADA}) WITH CHECK (${NADA})`);
      await q.query(`CREATE POLICY residente_delete ON ${t} AS RESTRICTIVE FOR DELETE TO keyloop_app USING (${NADA})`);
      await q.query(`GRANT SELECT, INSERT, UPDATE ON ${t} TO keyloop_app`);
    }

    await q.query('ALTER TABLE avisos_whatsapp DROP CONSTRAINT IF EXISTS avisos_whatsapp_origen_ck');
    await q.query("ALTER TABLE avisos_whatsapp ADD CONSTRAINT avisos_whatsapp_origen_ck CHECK (origen IN ('caja', 'portal', 'whatsapp'))");
    await q.query('ALTER TABLE bitacora DROP CONSTRAINT IF EXISTS bitacora_autor_sistema_ck');
    await q.query("ALTER TABLE bitacora ADD CONSTRAINT bitacora_autor_sistema_ck CHECK (autor_sistema IS NULL OR autor_sistema IN ('migracion', 'recordatorios', 'whatsapp'))");

    await q.query('GRANT SELECT ON tags TO keyloop_acceso');
    await q.query('DROP POLICY IF EXISTS acceso_bot ON tags');
    await q.query('CREATE POLICY acceso_bot ON tags FOR SELECT TO keyloop_acceso USING (true)');
    await comoAcceso(q, async () => {
      await q.query(`DROP FUNCTION IF EXISTS ${FIRMA}`);
      await q.query(`CREATE FUNCTION bot_titulares(p_celular text)
        RETURNS TABLE (titular_id uuid, empresa_id uuid, privada_id uuid, privada_nombre text, unidad_clave text, nombre text, bot_activo boolean,
          modalidad_cobro text, n_tags integer, avisos_activos boolean)
        STABLE ${definer} AS $$
        BEGIN
          IF NOT app_es_bot() THEN RETURN; END IF;
          RETURN QUERY SELECT r.titular_id, r.empresa_id, r.privada_id, r.privada_nombre, r.unidad_clave, r.nombre, p.bot_activo,
              p.modalidad_cobro, (SELECT count(*)::int FROM tags g WHERE g.titular_id = r.titular_id AND g.estado_admin <> 'cancelado'), p.recordatorios_activos
            FROM residente_titulares(p_celular) r JOIN privadas p ON p.id = r.privada_id;
        END $$`);
    });
    await q.query(`REVOKE ALL ON FUNCTION ${FIRMA} FROM PUBLIC`);
    await q.query(`GRANT EXECUTE ON FUNCTION ${FIRMA} TO keyloop_app`);
  }

  public async down(q: QueryRunner): Promise<void> {
    // Con FORCE el dueño no ve filas: se quita para comprobar, en el mismo DO (si falla, se revierte con él).
    await q.query(`DO $$ BEGIN
      IF to_regclass('bot_entrantes') IS NOT NULL THEN
        EXECUTE 'ALTER TABLE bot_entrantes NO FORCE ROW LEVEL SECURITY';
        IF EXISTS (SELECT 1 FROM bot_entrantes) THEN
          RAISE EXCEPTION 'El bot ya recibió mensajes: no se revierte la migración del bot' USING ERRCODE = '55000';
        END IF;
      END IF;
      EXECUTE 'ALTER TABLE avisos_whatsapp NO FORCE ROW LEVEL SECURITY';
      EXECUTE 'ALTER TABLE bitacora NO FORCE ROW LEVEL SECURITY';
      IF EXISTS (SELECT 1 FROM avisos_whatsapp WHERE origen = 'whatsapp') OR EXISTS (SELECT 1 FROM bitacora WHERE autor_sistema = 'whatsapp') THEN
        RAISE EXCEPTION 'Hay avisos o bitácora escritos desde WhatsApp: no se revierte la migración del bot' USING ERRCODE = '55000';
      END IF;
      EXECUTE 'ALTER TABLE avisos_whatsapp FORCE ROW LEVEL SECURITY';
      EXECUTE 'ALTER TABLE bitacora FORCE ROW LEVEL SECURITY';
    END $$`);
    await comoAcceso(q, async () => {
      await q.query(`DROP FUNCTION IF EXISTS ${FIRMA}`);
    });
    await q.query('DROP POLICY IF EXISTS acceso_bot ON tags');
    await q.query('REVOKE SELECT ON tags FROM keyloop_acceso');
    await q.query('ALTER TABLE bitacora DROP CONSTRAINT IF EXISTS bitacora_autor_sistema_ck');
    await q.query("ALTER TABLE bitacora ADD CONSTRAINT bitacora_autor_sistema_ck CHECK (autor_sistema IS NULL OR autor_sistema IN ('migracion', 'recordatorios'))");
    await q.query('ALTER TABLE avisos_whatsapp DROP CONSTRAINT IF EXISTS avisos_whatsapp_origen_ck');
    await q.query("ALTER TABLE avisos_whatsapp ADD CONSTRAINT avisos_whatsapp_origen_ck CHECK (origen IN ('caja', 'portal'))");
    for (const t of [...TABLAS].reverse()) await q.query(`DROP TABLE IF EXISTS ${t}`);
    await q.query('DROP FUNCTION IF EXISTS app_es_bot()');
    await q.query('ALTER TABLE privadas DROP COLUMN IF EXISTS bot_activo');
  }
}
