import { MigrationInterface, QueryRunner } from 'typeorm';
import { comoAcceso, definer, permisos } from '../sql-residente';

/**
 * Avisos al equipo (spec 056, E4). Escrita a mano. No toca filas.
 * - `avisos_equipo`: de una privada y para uno o más roles, de `inicio` a `fin`. No se editan: se retiran (`retirado_en`, lo único que se puede
 *   actualizar). Además del aislamiento por empresa y privada, cada rol solo lee los suyos y solo el administrador escribe (políticas RESTRICTIVE).
 * - `avisos_equipo_vistos`: quién tocó «Entendido».
 * - `avisos_equipo_vigentes`: el índice de la consulta que cada pantalla repite cada 30 s.
 * - `acceso_sondear_sesion()`: como `acceso_resolver_sesion`, con las mismas revisiones, pero sin marcar actividad: la usa quien manda `X-Sondeo: 1`,
 *   para que preguntar sola no mantenga viva una sesión abandonada.
 * `down` falla con 55000 si ya hay avisos.
 */
const A = 'avisos_equipo';
const V = 'avisos_equipo_vistos';
const SONDEAR = 'acceso_sondear_sesion(text, interval)';
const operativa = 'empresa_id = app_empresa() AND privada_id = ANY(app_privadas())';
const nada = 'NOT app_es_residente()';
// En línea y no con `app_es_administrador()`: la migración 035 borra esa función en su `down` y estas políticas lo impedirían.
const admin = "current_setting('app.rol', true) = 'administrador'";

export class AvisosEquipo1797281000000 implements MigrationInterface {
  name = 'AvisosEquipo1797281000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE TABLE ${A} (
      creado_en timestamptz NOT NULL DEFAULT now(), creado_por uuid NOT NULL, actualizado_en timestamptz NOT NULL DEFAULT now(), actualizado_por uuid,
      id uuid NOT NULL DEFAULT gen_random_uuid(), empresa_id uuid NOT NULL, privada_id uuid NOT NULL,
      titulo text NOT NULL, texto text NOT NULL, roles text[] NOT NULL, inicio timestamptz NOT NULL, fin timestamptz NOT NULL,
      idempotency_key text NOT NULL, retirado_en timestamptz, retirado_por uuid,
      CONSTRAINT ${A}_pk PRIMARY KEY (id),
      CONSTRAINT ${A}_privada_uq UNIQUE (privada_id, id),
      CONSTRAINT ${A}_llave_uq UNIQUE (privada_id, idempotency_key),
      CONSTRAINT ${A}_titulo_ck CHECK (btrim(titulo) <> '' AND char_length(titulo) <= 60),
      CONSTRAINT ${A}_texto_ck CHECK (btrim(texto) <> '' AND char_length(texto) <= 280),
      CONSTRAINT ${A}_roles_ck CHECK (cardinality(roles) > 0 AND roles <@ ARRAY['cajero', 'supervisor', 'administrador']),
      CONSTRAINT ${A}_fechas_ck CHECK (fin > inicio),
      CONSTRAINT ${A}_retiro_ck CHECK ((retirado_en IS NULL) = (retirado_por IS NULL)),
      CONSTRAINT ${A}_privada_fk FOREIGN KEY (empresa_id, privada_id) REFERENCES privadas (empresa_id, id),
      CONSTRAINT ${A}_creado_fk FOREIGN KEY (empresa_id, creado_por) REFERENCES usuarios (empresa_id, id),
      CONSTRAINT ${A}_retirado_fk FOREIGN KEY (empresa_id, retirado_por) REFERENCES usuarios (empresa_id, id))`);
    await q.query(`CREATE INDEX ${A}_vigentes ON ${A} (privada_id, fin) WHERE retirado_en IS NULL`);
    await q.query(`CREATE TABLE ${V} (
      aviso_id uuid NOT NULL, usuario_id uuid NOT NULL, empresa_id uuid NOT NULL, privada_id uuid NOT NULL, visto_en timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT ${V}_pk PRIMARY KEY (aviso_id, usuario_id),
      CONSTRAINT ${V}_aviso_fk FOREIGN KEY (privada_id, aviso_id) REFERENCES ${A} (privada_id, id),
      CONSTRAINT ${V}_privada_fk FOREIGN KEY (empresa_id, privada_id) REFERENCES privadas (empresa_id, id),
      CONSTRAINT ${V}_usuario_fk FOREIGN KEY (empresa_id, usuario_id) REFERENCES usuarios (empresa_id, id))`);

    for (const t of [A, V]) {
      await q.query(`ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY`);
      await q.query(`ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`);
      await q.query(`CREATE POLICY aislamiento ON ${t} TO keyloop_app USING (${operativa}) WITH CHECK (${operativa})`);
      await q.query(`CREATE POLICY residente_select ON ${t} AS RESTRICTIVE FOR SELECT TO keyloop_app USING (${nada})`);
      await q.query(`CREATE POLICY residente_insert ON ${t} AS RESTRICTIVE FOR INSERT TO keyloop_app WITH CHECK (${nada})`);
      await q.query(`CREATE POLICY residente_update ON ${t} AS RESTRICTIVE FOR UPDATE TO keyloop_app USING (${nada}) WITH CHECK (${nada})`);
      await q.query(`CREATE POLICY residente_delete ON ${t} AS RESTRICTIVE FOR DELETE TO keyloop_app USING (${nada})`);
    }
    await q.query(`CREATE POLICY rol_select ON ${A} AS RESTRICTIVE FOR SELECT TO keyloop_app USING (${admin} OR current_setting('app.rol', true) = ANY(roles))`);
    await q.query(`CREATE POLICY rol_insert ON ${A} AS RESTRICTIVE FOR INSERT TO keyloop_app WITH CHECK (${admin})`);
    await q.query(`CREATE POLICY rol_update ON ${A} AS RESTRICTIVE FOR UPDATE TO keyloop_app USING (${admin}) WITH CHECK (${admin})`);
    await q.query(`GRANT SELECT, INSERT, UPDATE (retirado_en, retirado_por, actualizado_en, actualizado_por) ON ${A} TO keyloop_app`);
    await q.query(`GRANT SELECT, INSERT ON ${V} TO keyloop_app`);

    await comoAcceso(q, async () => {
      await q.query(`CREATE FUNCTION acceso_sondear_sesion(p_token text, p_inactividad interval)
        RETURNS TABLE (sesion_id uuid, usuario_id uuid, empresa_id uuid, rol text, nombre text, privadas uuid[], privada_activa_id uuid) STABLE ${definer} AS $$
        BEGIN
          RETURN QUERY
          SELECT s.id, u.id, u.empresa_id, u.rol, u.nombre, acceso_privadas_permitidas(u.id),
            CASE WHEN s.privada_activa_id = ANY(acceso_privadas_permitidas(u.id)) THEN s.privada_activa_id END
          FROM sesiones s JOIN usuarios u ON u.id = s.usuario_id AND u.activo
          WHERE s.token_sha256 = p_token AND s.expira_en > now() AND s.ultima_actividad > now() - p_inactividad;
        END $$`);
    });
    await permisos(q, [], [SONDEAR]);
  }

  public async down(q: QueryRunner): Promise<void> {
    // Con FORCE el dueño no ve filas: se quita para comprobar (si hay, se revierte todo).
    await q.query(`ALTER TABLE ${A} NO FORCE ROW LEVEL SECURITY`);
    await q.query(`DO $$ BEGIN IF EXISTS (SELECT 1 FROM ${A}) THEN RAISE EXCEPTION 'Hay avisos al equipo: no se revierte la migración' USING ERRCODE = '55000'; END IF; END $$`);
    await comoAcceso(q, async () => {
      await q.query(`DROP FUNCTION ${SONDEAR}`);
    });
    await q.query(`DROP TABLE ${V}`);
    await q.query(`DROP TABLE ${A}`);
  }
}
