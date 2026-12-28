import { MigrationInterface, QueryRunner } from 'typeorm';
import { comoAcceso, definer } from '../sql-residente';

/**
 * Firma en el celular (spec 045, G5).
 * - `enlaces_firma`: un código por titular para firmar lo que le falta. Del token solo se guarda su huella, que `keyloop_app` puede escribir pero no
 *   leer. Vence a los 30 minutos y hay uno vivo por titular: pedir otro cancela el anterior. `leido`: qué texto se mostró con él y con qué datos.
 *   `terminado_en`: se firmó todo lo que faltaba; cuenta como cancelado y solo sirve para repetir el último envío si se perdió la respuesta.
 * - `enlace_firma_resolver()`: lo único que se puede hacer con un token sin sesión. SECURITY DEFINER de `keyloop_acceso`; devuelve ids solo si el código
 *   sirve (o ya terminó, y lo dice), quien lo creó sigue activo y con esa privada, y el titular no está de baja.
 * - `acceso_cambiar_contrasena()`: la de siempre, y además cancela los códigos de quien cambia su contraseña. Como para eso espera un candado, vuelve a
 *   revisar la sesión al tomarlo.
 * - `firmas_titular`: de una firma en el celular queda además el enlace, la IP y el navegador.
 * `down` falla con 55000 si ya se firmó algo en un celular.
 */
const T = 'enlaces_firma';
const RESOLVER = 'enlace_firma_resolver(text, interval)';

/** La de `1795733500000-contrasena`; con `codigos`, cancela los códigos de firma antes de tocar al usuario, con el mismo candado que toma la API. */
const cambiarContrasena = (codigos: boolean) => `CREATE OR REPLACE FUNCTION acceso_cambiar_contrasena(p_token text, p_hash text, p_inactividad interval) RETURNS integer ${definer} AS $$
      DECLARE uid uuid; emp uuid; cerradas integer;
      BEGIN
        SELECT u.id, u.empresa_id INTO uid, emp FROM sesiones s JOIN usuarios u ON u.id = s.usuario_id
          WHERE s.token_sha256 = p_token AND u.activo AND s.expira_en > now() AND s.ultima_actividad > now() - p_inactividad;
        IF uid IS NULL THEN RETURN NULL; END IF;${codigos ? `
        PERFORM pg_advisory_xact_lock(hashtext('codigo-firma:' || uid::text));
        -- Mientras esperaba, un administrador pudo restablecerla o desactivarlo: sin sesión ya no cambia nada.
        IF NOT EXISTS (SELECT 1 FROM sesiones s JOIN usuarios u ON u.id = s.usuario_id
          WHERE s.token_sha256 = p_token AND u.activo AND s.expira_en > now() AND s.ultima_actividad > now() - p_inactividad) THEN RETURN NULL; END IF;
        UPDATE ${T} SET cancelado_en = now(), actualizado_en = now(), actualizado_por = uid WHERE creado_por = uid AND cancelado_en IS NULL;` : ''}
        UPDATE usuarios SET hash = p_hash, actualizado_en = now(), actualizado_por = uid WHERE id = uid;
        DELETE FROM sesiones WHERE usuario_id = uid AND token_sha256 <> p_token;
        GET DIAGNOSTICS cerradas = ROW_COUNT;
        INSERT INTO bitacora (empresa_id, privada_id, usuario_id, entidad, entidad_id, accion, despues)
          VALUES (emp, NULL, uid, 'usuario', uid::text, 'cambiar_contrasena', jsonb_build_object('sesionesCerradas', cerradas));
        RETURN cerradas;
      END $$`;

export class EnlacesFirma1797279800000 implements MigrationInterface {
  name = 'EnlacesFirma1797279800000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE TABLE IF NOT EXISTS ${T} (
      creado_en timestamptz NOT NULL DEFAULT now(), creado_por uuid NOT NULL, actualizado_en timestamptz NOT NULL DEFAULT now(), actualizado_por uuid,
      id uuid NOT NULL DEFAULT gen_random_uuid(), empresa_id uuid NOT NULL, privada_id uuid NOT NULL, titular_id uuid NOT NULL,
      token_sha256 text NOT NULL, expira_en timestamptz NOT NULL, abierto_en timestamptz, cancelado_en timestamptz, terminado_en timestamptz, leido jsonb NOT NULL DEFAULT '{}',
      CONSTRAINT ${T}_pk PRIMARY KEY (id),
      CONSTRAINT ${T}_token_uq UNIQUE (token_sha256),
      CONSTRAINT ${T}_privada_uq UNIQUE (privada_id, id),
      CONSTRAINT ${T}_token_ck CHECK (token_sha256 ~ '^[0-9a-f]{64}$'),
      CONSTRAINT ${T}_vida_ck CHECK (expira_en > creado_en AND expira_en <= creado_en + interval '30 minutes'),
      CONSTRAINT ${T}_terminado_ck CHECK (terminado_en IS NULL OR cancelado_en IS NOT NULL),
      CONSTRAINT ${T}_privada_fk FOREIGN KEY (empresa_id, privada_id) REFERENCES privadas (empresa_id, id),
      CONSTRAINT ${T}_titular_fk FOREIGN KEY (privada_id, titular_id) REFERENCES titulares (privada_id, id),
      CONSTRAINT ${T}_creado_fk FOREIGN KEY (empresa_id, creado_por) REFERENCES usuarios (empresa_id, id))`);
    await q.query(`CREATE UNIQUE INDEX IF NOT EXISTS ${T}_vivo_uq ON ${T} (titular_id) WHERE cancelado_en IS NULL`);
    await q.query(`CREATE INDEX IF NOT EXISTS ${T}_vivos_de ON ${T} (creado_por) WHERE cancelado_en IS NULL`);
    await q.query(`ALTER TABLE ${T} ENABLE ROW LEVEL SECURITY`);
    await q.query(`ALTER TABLE ${T} FORCE ROW LEVEL SECURITY`);
    for (const p of ['aislamiento', 'acceso', 'acceso_cancela', 'residente_select', 'residente_insert', 'residente_update', 'residente_delete']) await q.query(`DROP POLICY IF EXISTS ${p} ON ${T}`);
    const operativa = 'empresa_id = app_empresa() AND privada_id = ANY(app_privadas())';
    await q.query(`CREATE POLICY aislamiento ON ${T} TO keyloop_app USING (${operativa}) WITH CHECK (${operativa})`);
    await q.query(`CREATE POLICY acceso ON ${T} FOR SELECT TO keyloop_acceso USING (true)`);
    await q.query(`CREATE POLICY acceso_cancela ON ${T} FOR UPDATE TO keyloop_acceso USING (true) WITH CHECK (true)`);
    const nada = 'NOT app_es_residente()';
    await q.query(`CREATE POLICY residente_select ON ${T} AS RESTRICTIVE FOR SELECT TO keyloop_app USING (${nada})`);
    await q.query(`CREATE POLICY residente_insert ON ${T} AS RESTRICTIVE FOR INSERT TO keyloop_app WITH CHECK (${nada})`);
    await q.query(`CREATE POLICY residente_update ON ${T} AS RESTRICTIVE FOR UPDATE TO keyloop_app USING (${nada}) WITH CHECK (${nada})`);
    await q.query(`CREATE POLICY residente_delete ON ${T} AS RESTRICTIVE FOR DELETE TO keyloop_app USING (${nada})`);
    // Sin la huella del token al leer; y de lo escrito solo cambian estas columnas.
    await q.query(`GRANT SELECT (creado_en, creado_por, actualizado_en, actualizado_por, id, empresa_id, privada_id, titular_id, expira_en, abierto_en, cancelado_en, terminado_en, leido) ON ${T} TO keyloop_app`);
    await q.query(`GRANT INSERT, UPDATE (abierto_en, cancelado_en, terminado_en, leido, actualizado_en, actualizado_por) ON ${T} TO keyloop_app`);
    await q.query(`GRANT SELECT, UPDATE (cancelado_en, actualizado_en, actualizado_por) ON ${T} TO keyloop_acceso`);

    await comoAcceso(q, async () => {
      await q.query(`DROP FUNCTION IF EXISTS ${RESOLVER}`);
      await q.query(`CREATE FUNCTION enlace_firma_resolver(p_token_sha text, p_gracia interval)
        RETURNS TABLE (enlace_id uuid, empresa_id uuid, privada_id uuid, titular_id uuid, usuario_id uuid, terminado boolean) STABLE ${definer} AS $$
        #variable_conflict use_column
        BEGIN
          RETURN QUERY SELECT e.id, e.empresa_id, e.privada_id, e.titular_id, e.creado_por, e.terminado_en IS NOT NULL FROM ${T} e
            JOIN usuarios u ON u.id = e.creado_por AND u.activo
            JOIN titulares t ON t.id = e.titular_id AND t.estado <> 'baja'
            WHERE e.token_sha256 = p_token_sha AND (e.cancelado_en IS NULL OR e.terminado_en IS NOT NULL) AND e.expira_en > now() - p_gracia AND e.privada_id = ANY(acceso_privadas_permitidas(e.creado_por));
        END $$`);
      await q.query(cambiarContrasena(true));
    });
    await q.query(`REVOKE ALL ON FUNCTION ${RESOLVER} FROM PUBLIC`);
    await q.query(`GRANT EXECUTE ON FUNCTION ${RESOLVER} TO keyloop_app`);

    for (const c of ['enlace_id uuid', 'ip text', 'navegador text']) await q.query(`ALTER TABLE firmas_titular ADD COLUMN IF NOT EXISTS ${c}`);
    for (const c of ['firmas_titular_enlace_fk', 'firmas_titular_celular_ck']) await q.query(`ALTER TABLE firmas_titular DROP CONSTRAINT IF EXISTS ${c}`);
    await q.query(`ALTER TABLE firmas_titular ADD CONSTRAINT firmas_titular_enlace_fk FOREIGN KEY (privada_id, enlace_id) REFERENCES ${T} (privada_id, id)`);
    await q.query(`ALTER TABLE firmas_titular ADD CONSTRAINT firmas_titular_celular_ck CHECK (
      (medio = 'celular' AND enlace_id IS NOT NULL AND ip IS NOT NULL) OR (medio <> 'celular' AND enlace_id IS NULL AND ip IS NULL AND navegador IS NULL))`);
    // La caja consulta la lista cada pocos segundos mientras espera; el único parcial no sirve para esa consulta.
    await q.query('CREATE INDEX IF NOT EXISTS firmas_titular_titular ON firmas_titular (titular_id, firmado_en)');
  }

  public async down(q: QueryRunner): Promise<void> {
    // Con FORCE el dueño no ve filas: se quita para comprobar, en el mismo DO (si falla, se revierte con él).
    await q.query(`DO $$ DECLARE hay boolean; BEGIN
      IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'firmas_titular' AND column_name = 'enlace_id') THEN
        EXECUTE 'ALTER TABLE firmas_titular NO FORCE ROW LEVEL SECURITY';
        EXECUTE 'SELECT EXISTS (SELECT 1 FROM firmas_titular WHERE enlace_id IS NOT NULL)' INTO hay;
        IF hay THEN
          RAISE EXCEPTION 'Hay documentos firmados en un celular: no se revierte la migración' USING ERRCODE = '55000';
        END IF;
        EXECUTE 'ALTER TABLE firmas_titular FORCE ROW LEVEL SECURITY';
        EXECUTE 'DROP INDEX IF EXISTS firmas_titular_titular';
        EXECUTE 'ALTER TABLE firmas_titular DROP CONSTRAINT IF EXISTS firmas_titular_celular_ck, DROP CONSTRAINT IF EXISTS firmas_titular_enlace_fk';
        EXECUTE 'ALTER TABLE firmas_titular DROP COLUMN enlace_id, DROP COLUMN ip, DROP COLUMN navegador';
      END IF;
    END $$`);
    await comoAcceso(q, async () => {
      await q.query(`DROP FUNCTION IF EXISTS ${RESOLVER}`);
      await q.query(cambiarContrasena(false));
    });
    await q.query(`DROP TABLE IF EXISTS ${T}`);
  }
}
