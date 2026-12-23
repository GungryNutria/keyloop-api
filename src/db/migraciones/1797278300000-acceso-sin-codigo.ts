import { MigrationInterface, QueryRunner } from 'typeorm';
import { comoAcceso, definer, permisos } from '../sql-residente';

/**
 * Escrita a mano: acceso sin código de verificación (spec 031). Solo funciones `residente_*` SECURITY DEFINER; ninguna tabla ni columna.
 *
 * - `residente_crear_cuenta`: crea la cuenta de un celular que aún no tiene y abre la sesión. Toma el mismo candado `cuenta:` que
 *   `residente_fijar_contrasena` y **no contiene ningún UPDATE**: sobre una cuenta que ya existe responde `cuenta_ya_existe` y no toca
 *   nada (la llave única de `cuentas_residente.celular` queda como segunda barrera).
 * - `residente_restablecer`: la caja borra la cuenta del portal de un celular (con `residente_eliminar_cuenta`: las sesiones caen por
 *   `ON DELETE CASCADE`, se limpia el bloqueo `entrar:` y la baja queda en `avisos_privacidad_bajas`). Toma `cuenta:` antes de leer la
 *   cuenta: dos restablecimientos a la vez dan `ok` y `sin_cuenta`, nunca un error.
 * - `residente_cambiar_contrasena`: cambia el hash solo si sigue siendo el que se comprobó y cierra las demás sesiones.
 * - `residente_cuenta_portal`: cuándo se creó la cuenta del celular (para la ficha de la caja), o nulo.
 *
 * `down` borra las cuatro funciones; no hay datos que revertir.
 */

const conflicto = '#variable_conflict use_column';

const FIRMAS = [
  'residente_crear_cuenta(text, text, text, text, interval)',
  'residente_restablecer(text)',
  'residente_cambiar_contrasena(uuid, text, text, text)',
  'residente_cuenta_portal(text)',
];

const SQL = [
  `CREATE FUNCTION residente_crear_cuenta(p_celular text, p_hash text, p_token_sha text, p_canal text, p_vida interval)
    RETURNS TABLE (resultado text, cuenta_id uuid) ${definer} AS $$
    ${conflicto}
    DECLARE c text := btrim(p_celular); cuenta uuid;
    BEGIN
      PERFORM pg_advisory_xact_lock(hashtext('cuenta:' || c));
      IF NOT EXISTS (SELECT 1 FROM residente_titulares(c)) THEN RETURN QUERY SELECT 'no_registrado', NULL::uuid; RETURN; END IF;
      IF EXISTS (SELECT 1 FROM cuentas_residente a WHERE a.celular = c) THEN RETURN QUERY SELECT 'cuenta_ya_existe', NULL::uuid; RETURN; END IF;
      INSERT INTO cuentas_residente (celular, hash) VALUES (c, p_hash) RETURNING id INTO cuenta;
      PERFORM residente_crear_sesion(cuenta, p_token_sha, p_canal, p_vida);
      RETURN QUERY SELECT 'ok', cuenta;
    END $$`,
  `CREATE FUNCTION residente_restablecer(p_celular text)
    RETURNS TABLE (resultado text, cuenta_id uuid, sesiones integer) ${definer} AS $$
    ${conflicto}
    DECLARE c text := btrim(p_celular); cuenta uuid; n integer;
    BEGIN
      PERFORM pg_advisory_xact_lock(hashtext('cuenta:' || c));
      SELECT a.id INTO cuenta FROM cuentas_residente a WHERE a.celular = c;
      IF cuenta IS NULL THEN RETURN QUERY SELECT 'sin_cuenta', NULL::uuid, 0; RETURN; END IF;
      SELECT count(*)::integer INTO n FROM sesiones_residente s WHERE s.cuenta_id = cuenta;
      PERFORM residente_eliminar_cuenta(cuenta);
      RETURN QUERY SELECT 'ok', cuenta, n;
    END $$`,
  `CREATE FUNCTION residente_cambiar_contrasena(p_cuenta uuid, p_hash_actual text, p_hash_nuevo text, p_token_sha text)
    RETURNS boolean ${definer} AS $$
    DECLARE n integer;
    BEGIN
      UPDATE cuentas_residente a SET hash = p_hash_nuevo, contrasena_en = now() WHERE a.id = p_cuenta AND a.hash = p_hash_actual;
      GET DIAGNOSTICS n = ROW_COUNT;
      IF n = 0 THEN RETURN false; END IF;
      DELETE FROM sesiones_residente s WHERE s.cuenta_id = p_cuenta AND s.token_sha256 <> p_token_sha;
      RETURN true;
    END $$`,
  `CREATE FUNCTION residente_cuenta_portal(p_celular text) RETURNS timestamptz ${definer} AS $$
    BEGIN
      RETURN (SELECT a.creada_en FROM cuentas_residente a WHERE a.celular = btrim(p_celular));
    END $$`,
];

export class AccesoSinCodigo1797278300000 implements MigrationInterface {
  name = 'AccesoSinCodigo1797278300000';

  public async up(q: QueryRunner): Promise<void> {
    await comoAcceso(q, async () => {
      for (const sql of SQL) await q.query(sql);
    });
    await permisos(q, [], FIRMAS);
  }

  public async down(q: QueryRunner): Promise<void> {
    for (const f of FIRMAS) await q.query(`DROP FUNCTION IF EXISTS ${f}`);
  }
}
