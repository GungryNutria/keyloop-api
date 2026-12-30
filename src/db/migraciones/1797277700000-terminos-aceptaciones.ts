import { MigrationInterface, QueryRunner } from 'typeorm';
import { comoAcceso, definer, permisos } from '../sql-residente';

/**
 * Escrita a mano: evidencia de la aceptación de los términos y condiciones del portal del residente (spec 025, T-5). Misma forma, RLS
 * y grants que `avisos_privacidad_aceptaciones` (1797277000000, spec 023):
 *
 * - `terminos_aceptaciones`: global (la aceptación es de la cuenta, no de la privada), **append-only**. Solo `keyloop_acceso` (dueño de
 *   las funciones `residente_*`) tiene `SELECT, INSERT`; `keyloop_app` no tiene grants y llega solo por las dos funciones. El trigger
 *   rechaza UPDATE, DELETE y TRUNCATE a cualquiera, también al dueño (que con TRUNCATE se saltaría RLS).
 * - Sin FK a `cuentas_residente`: eliminar la cuenta no borra la prueba; por eso se copia el celular. La fecha de la baja ya la guarda
 *   `avisos_privacidad_bajas` (por cuenta), que sirve también para la retención de esta evidencia.
 * - RLS forzado con políticas para `keyloop_acceso` y las 4 `residente_*` RESTRICTIVE para `keyloop_app` (como toda tabla de public).
 * - `residente_aceptar_terminos` es idempotente por (cuenta, versión); `residente_terminos_aceptado` alimenta la compuerta
 *   `ACEPTAR_TERMINOS`.
 *
 * No toca `pagos_terminos_aceptaciones` (los términos del Pagar, por pago).
 *
 * `down` (solo dev; en producción el rollback es restaurar el respaldo) borra funciones, trigger y tabla con su evidencia.
 */

const T = 'terminos_aceptaciones';
const FUNCIONES = ['residente_aceptar_terminos(uuid, text, text, text, text, text)', 'residente_terminos_aceptado(uuid, text)'];

const SQL_FUNCIONES = [
  // El celular sale de la cuenta (no del cliente). Sin cuenta, no se inserta nada y se avisa.
  `CREATE FUNCTION residente_aceptar_terminos(p_cuenta uuid, p_version text, p_sha text, p_ip text, p_canal text, p_momento text) RETURNS void ${definer} AS $$
    BEGIN
      INSERT INTO ${T} (cuenta_id, celular, version, texto_sha256, ip, canal, momento)
        SELECT p_cuenta, a.celular, p_version, p_sha, p_ip, p_canal, p_momento FROM cuentas_residente a WHERE a.id = p_cuenta
        ON CONFLICT (cuenta_id, version) DO NOTHING;
      IF NOT FOUND AND NOT EXISTS (SELECT 1 FROM ${T} x WHERE x.cuenta_id = p_cuenta AND x.version = p_version) THEN
        RAISE EXCEPTION 'La cuenta % no existe', p_cuenta;
      END IF;
    END $$`,
  `CREATE FUNCTION residente_terminos_aceptado(p_cuenta uuid, p_version text) RETURNS boolean ${definer} AS $$
    BEGIN
      RETURN EXISTS (SELECT 1 FROM ${T} x WHERE x.cuenta_id = p_cuenta AND x.version = p_version);
    END $$`,
];

export class TerminosAceptaciones1797277700000 implements MigrationInterface {
  name = 'TerminosAceptaciones1797277700000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE TABLE ${T} (
      id uuid NOT NULL DEFAULT gen_random_uuid(),
      cuenta_id uuid NOT NULL,
      celular text NOT NULL,
      version text NOT NULL,
      texto_sha256 text NOT NULL,
      aceptado_en timestamptz NOT NULL DEFAULT now(),
      ip text NOT NULL,
      canal text NOT NULL,
      momento text NOT NULL,
      CONSTRAINT ${T}_pk PRIMARY KEY (id),
      CONSTRAINT ${T}_uq UNIQUE (cuenta_id, version),
      CONSTRAINT ${T}_celular_ck CHECK (celular ~ '^[0-9]{10}$'),
      CONSTRAINT ${T}_version_ck CHECK (version ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}(-[0-9]+)?$'),
      CONSTRAINT ${T}_sha_ck CHECK (texto_sha256 ~ '^[0-9a-f]{64}$'),
      CONSTRAINT ${T}_ip_ck CHECK (ip <> ''),
      CONSTRAINT ${T}_canal_ck CHECK (canal IN ('app', 'web')),
      CONSTRAINT ${T}_momento_ck CHECK (momento IN ('registro', 'reaceptacion')))`);

    // Append-only de verdad: ni el dueño puede cambiar o borrar la evidencia.
    await q.query(
      "CREATE FUNCTION terminos_inmutable() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'La evidencia de los términos y condiciones es de solo inserción' USING ERRCODE = '42501'; END $$",
    );
    await q.query(`CREATE TRIGGER ${T}_inmutable BEFORE UPDATE OR DELETE ON ${T} FOR EACH ROW EXECUTE FUNCTION terminos_inmutable()`);
    await q.query(`CREATE TRIGGER ${T}_inmutable_truncate BEFORE TRUNCATE ON ${T} FOR EACH STATEMENT EXECUTE FUNCTION terminos_inmutable()`);

    const nada = 'NOT app_es_residente()';
    await q.query(`GRANT SELECT, INSERT ON ${T} TO keyloop_acceso`);
    await q.query(`ALTER TABLE ${T} ENABLE ROW LEVEL SECURITY`);
    await q.query(`ALTER TABLE ${T} FORCE ROW LEVEL SECURITY`);
    await q.query(`CREATE POLICY acceso_select ON ${T} FOR SELECT TO keyloop_acceso USING (true)`);
    await q.query(`CREATE POLICY acceso_insert ON ${T} FOR INSERT TO keyloop_acceso WITH CHECK (true)`);
    await q.query(`CREATE POLICY residente_select ON ${T} AS RESTRICTIVE FOR SELECT TO keyloop_app USING (${nada})`);
    await q.query(`CREATE POLICY residente_insert ON ${T} AS RESTRICTIVE FOR INSERT TO keyloop_app WITH CHECK (${nada})`);
    await q.query(`CREATE POLICY residente_update ON ${T} AS RESTRICTIVE FOR UPDATE TO keyloop_app USING (${nada}) WITH CHECK (${nada})`);
    await q.query(`CREATE POLICY residente_delete ON ${T} AS RESTRICTIVE FOR DELETE TO keyloop_app USING (${nada})`);

    await comoAcceso(q, async () => {
      for (const sql of SQL_FUNCIONES) await q.query(sql);
    });
    await permisos(q, [], FUNCIONES);
  }

  public async down(q: QueryRunner): Promise<void> {
    for (const f of FUNCIONES) await q.query(`DROP FUNCTION IF EXISTS ${f}`);
    await q.query(`DROP TABLE IF EXISTS ${T}`);
    await q.query('DROP FUNCTION IF EXISTS terminos_inmutable()');
  }
}
