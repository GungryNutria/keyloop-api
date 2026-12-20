import { MigrationInterface, QueryRunner } from 'typeorm';
import { comoAcceso, definer, funciones, permisos } from '../sql-residente';

/**
 * Escrita a mano: evidencia de la aceptación del aviso de privacidad (spec 023, R-3).
 *
 * - `avisos_privacidad_aceptaciones`: global (la aceptación es de la cuenta, no de la privada), **append-only**. Solo
 *   `keyloop_acceso` (dueño de las funciones `residente_*`) tiene `SELECT, INSERT`; `keyloop_app` no tiene grants y llega
 *   solo por las dos funciones. El trigger rechaza UPDATE, DELETE y TRUNCATE a cualquiera, también al dueño (que con
 *   TRUNCATE se saltaría RLS).
 * - Sin FK a `cuentas_residente`: eliminar la cuenta (REQ-R24) no borra la prueba (Q4 ⭐). Por eso se copia el celular.
 * - RLS forzado con políticas para `keyloop_acceso` y las 4 `residente_*` RESTRICTIVE para `keyloop_app` (como toda tabla de public).
 * - `residente_aceptar_aviso` es idempotente por (cuenta, versión); `residente_aviso_aceptado` alimenta la compuerta.
 * - Retención (decisión del Chief, 2026-12-19): la evidencia se conserva **5 años después de eliminar la cuenta**. Para el
 *   barrido futuro (no está en esta migración), `avisos_privacidad_bajas` guarda cuándo se eliminó cada cuenta: la llena
 *   `residente_eliminar_cuenta` (misma firma, `CREATE OR REPLACE`) en la misma transacción que borra la cuenta. También es
 *   append-only; el barrido será un procedimiento de DBA que borre la evidencia de las bajas con más de 5 años.
 *
 * `down` (solo dev; en producción el rollback es restaurar el respaldo) borra funciones, trigger y tabla con su evidencia.
 */

const FUNCIONES = ['residente_aceptar_aviso(uuid, text, text, text, text, text)', 'residente_aviso_aceptado(uuid, text)'];

const SQL_FUNCIONES = [
  // El celular sale de la cuenta (no del cliente). Sin cuenta, el NOT NULL de `celular` hace fallar el INSERT.
  `CREATE FUNCTION residente_aceptar_aviso(p_cuenta uuid, p_version text, p_sha text, p_ip text, p_canal text, p_momento text) RETURNS void ${definer} AS $$
    BEGIN
      INSERT INTO avisos_privacidad_aceptaciones (cuenta_id, celular, version, texto_sha256, ip, canal, momento)
        SELECT p_cuenta, a.celular, p_version, p_sha, p_ip, p_canal, p_momento FROM cuentas_residente a WHERE a.id = p_cuenta
        ON CONFLICT (cuenta_id, version) DO NOTHING;
      IF NOT FOUND AND NOT EXISTS (SELECT 1 FROM avisos_privacidad_aceptaciones x WHERE x.cuenta_id = p_cuenta AND x.version = p_version) THEN
        RAISE EXCEPTION 'La cuenta % no existe', p_cuenta;
      END IF;
    END $$`,
  `CREATE FUNCTION residente_aviso_aceptado(p_cuenta uuid, p_version text) RETURNS boolean ${definer} AS $$
    BEGIN
      RETURN EXISTS (SELECT 1 FROM avisos_privacidad_aceptaciones x WHERE x.cuenta_id = p_cuenta AND x.version = p_version);
    END $$`,
  `CREATE OR REPLACE FUNCTION residente_eliminar_cuenta(p_cuenta uuid) RETURNS void ${definer} AS $$
    DECLARE c text;
    BEGIN
      SELECT a.celular INTO c FROM cuentas_residente a WHERE a.id = p_cuenta;
      IF c IS NULL THEN RETURN; END IF;
      DELETE FROM cuentas_residente a WHERE a.id = p_cuenta;
      DELETE FROM codigos_residente k WHERE k.celular = c;
      DELETE FROM limites_residente l WHERE l.llave = 'entrar:' || c;
      INSERT INTO avisos_privacidad_bajas (cuenta_id) VALUES (p_cuenta);
    END $$`,
];

/** La de la 1797276100000 (`down`). */
const ELIMINAR_ORIGINAL = funciones('celular')
  .find((sql) => sql.startsWith('CREATE FUNCTION residente_eliminar_cuenta('))
  ?.replace('CREATE FUNCTION', 'CREATE OR REPLACE FUNCTION') as string;

const TABLAS = ['avisos_privacidad_aceptaciones', 'avisos_privacidad_bajas'];

export class AvisoPrivacidad1797277000000 implements MigrationInterface {
  name = 'AvisoPrivacidad1797277000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE TABLE avisos_privacidad_aceptaciones (
      id uuid NOT NULL DEFAULT gen_random_uuid(),
      cuenta_id uuid NOT NULL,
      celular text NOT NULL,
      version text NOT NULL,
      texto_sha256 text NOT NULL,
      aceptado_en timestamptz NOT NULL DEFAULT now(),
      ip text NOT NULL,
      canal text NOT NULL,
      momento text NOT NULL,
      CONSTRAINT avisos_privacidad_aceptaciones_pk PRIMARY KEY (id),
      CONSTRAINT avisos_privacidad_aceptaciones_uq UNIQUE (cuenta_id, version),
      CONSTRAINT avisos_privacidad_aceptaciones_celular_ck CHECK (celular ~ '^[0-9]{10}$'),
      CONSTRAINT avisos_privacidad_aceptaciones_version_ck CHECK (version ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}(-[0-9]+)?$'),
      CONSTRAINT avisos_privacidad_aceptaciones_sha_ck CHECK (texto_sha256 ~ '^[0-9a-f]{64}$'),
      CONSTRAINT avisos_privacidad_aceptaciones_ip_ck CHECK (ip <> ''),
      CONSTRAINT avisos_privacidad_aceptaciones_canal_ck CHECK (canal IN ('app', 'web')),
      CONSTRAINT avisos_privacidad_aceptaciones_momento_ck CHECK (momento IN ('registro', 'reaceptacion')))`);

    // Sin FK: la baja se registra justo cuando la cuenta deja de existir.
    await q.query(`CREATE TABLE avisos_privacidad_bajas (
      cuenta_id uuid NOT NULL,
      eliminada_en timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT avisos_privacidad_bajas_pk PRIMARY KEY (cuenta_id))`);

    // Append-only de verdad: ni el dueño puede cambiar o borrar la evidencia.
    await q.query(
      "CREATE FUNCTION avisos_privacidad_inmutable() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'La evidencia del aviso de privacidad es de solo inserción' USING ERRCODE = '42501'; END $$",
    );
    const nada = 'NOT app_es_residente()';
    for (const t of TABLAS) {
      await q.query(`CREATE TRIGGER ${t}_inmutable BEFORE UPDATE OR DELETE ON ${t} FOR EACH ROW EXECUTE FUNCTION avisos_privacidad_inmutable()`);
      await q.query(`CREATE TRIGGER ${t}_inmutable_truncate BEFORE TRUNCATE ON ${t} FOR EACH STATEMENT EXECUTE FUNCTION avisos_privacidad_inmutable()`);
      await q.query(`GRANT SELECT, INSERT ON ${t} TO keyloop_acceso`);
      await q.query(`ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY`);
      await q.query(`ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`);
      await q.query(`CREATE POLICY acceso_select ON ${t} FOR SELECT TO keyloop_acceso USING (true)`);
      await q.query(`CREATE POLICY acceso_insert ON ${t} FOR INSERT TO keyloop_acceso WITH CHECK (true)`);
      await q.query(`CREATE POLICY residente_select ON ${t} AS RESTRICTIVE FOR SELECT TO keyloop_app USING (${nada})`);
      await q.query(`CREATE POLICY residente_insert ON ${t} AS RESTRICTIVE FOR INSERT TO keyloop_app WITH CHECK (${nada})`);
      await q.query(`CREATE POLICY residente_update ON ${t} AS RESTRICTIVE FOR UPDATE TO keyloop_app USING (${nada}) WITH CHECK (${nada})`);
      await q.query(`CREATE POLICY residente_delete ON ${t} AS RESTRICTIVE FOR DELETE TO keyloop_app USING (${nada})`);
    }

    await comoAcceso(q, async () => {
      for (const sql of SQL_FUNCIONES) await q.query(sql);
    });
    await permisos(q, [], FUNCIONES);
  }

  public async down(q: QueryRunner): Promise<void> {
    await comoAcceso(q, async () => {
      await q.query(ELIMINAR_ORIGINAL);
    });
    for (const f of FUNCIONES) await q.query(`DROP FUNCTION IF EXISTS ${f}`);
    for (const t of TABLAS) await q.query(`DROP TABLE IF EXISTS ${t}`);
    await q.query('DROP FUNCTION IF EXISTS avisos_privacidad_inmutable()');
  }
}
