import { MigrationInterface, QueryRunner } from 'typeorm';
import { comoAcceso, definer, funciones, permisos } from '../sql-residente';

/**
 * Escrita a mano: sesión web del residente (spec 020, T-4; decisión del Chief Q3).
 *
 * - `sesiones_residente.canal`: `app` (Bearer, sin vencimiento, como en la PoC) o `web` (cookie `__Host-keyloop-residente`).
 * - `sesiones_residente.expira_en`: vida máxima de la sesión web (30 días por omisión); nula en la app.
 * - `residente_crear_sesion` y `residente_fijar_contrasena` reciben el canal y la vida máxima; `residente_resolver_sesion`
 *   recibe el canal con el que llegó el token (un token de la app no sirve como cookie ni al revés) y la inactividad
 *   permitida (7 días por omisión): una sesión web vencida se borra y responde como inexistente.
 *
 * `down` borra las sesiones web (la app no sabría qué hacer con ellas) y vuelve a las funciones de la 1797276100000.
 */

const conflicto = '#variable_conflict use_column';
const VIEJAS = ['residente_crear_sesion(uuid, text)', 'residente_fijar_contrasena(text, text, text, text, text)', 'residente_resolver_sesion(text)'];
const NUEVAS = [
  'residente_crear_sesion(uuid, text, text, interval)',
  'residente_fijar_contrasena(text, text, text, text, text, text, interval)',
  'residente_resolver_sesion(text, text, interval)',
];

const SQL_NUEVAS = [
  // Si la cuenta ve un solo titular, ese queda como activo. `p_vida` solo aplica a la web.
  `CREATE FUNCTION residente_crear_sesion(p_cuenta uuid, p_token_sha text, p_canal text, p_vida interval) RETURNS void ${definer} AS $$
    DECLARE c text; ids uuid[];
    BEGIN
      SELECT a.celular INTO c FROM cuentas_residente a WHERE a.id = p_cuenta;
      SELECT array_agg(t.titular_id) INTO ids FROM residente_titulares(c) t;
      INSERT INTO sesiones_residente (cuenta_id, token_sha256, titular_activo_id, canal, expira_en)
        VALUES (p_cuenta, p_token_sha, CASE WHEN cardinality(ids) = 1 THEN ids[1] END, p_canal, CASE WHEN p_canal = 'web' THEN now() + p_vida END);
    END $$`,
  `CREATE FUNCTION residente_fijar_contrasena(p_celular text, p_proposito text, p_verificacion_sha text, p_hash text, p_token_sha text, p_canal text, p_vida interval)
    RETURNS TABLE (resultado text, cuenta_id uuid) ${definer} AS $$
    ${conflicto}
    DECLARE c text := btrim(p_celular); cod uuid; cuenta uuid;
    BEGIN
      PERFORM pg_advisory_xact_lock(hashtext('cuenta:' || c));
      SELECT k.id INTO cod FROM codigos_residente k
        WHERE k.celular = c AND k.proposito = p_proposito AND k.verificacion_sha256 = p_verificacion_sha AND k.verificacion_hasta > now() FOR UPDATE;
      IF cod IS NULL THEN RETURN QUERY SELECT 'verificacion_invalida', NULL::uuid; RETURN; END IF;
      IF p_proposito = 'activar' THEN
        IF EXISTS (SELECT 1 FROM cuentas_residente a WHERE a.celular = c) THEN RETURN QUERY SELECT 'cuenta_ya_existe', NULL::uuid; RETURN; END IF;
        INSERT INTO cuentas_residente (celular, hash) VALUES (c, p_hash) RETURNING id INTO cuenta;
      ELSE
        UPDATE cuentas_residente a SET hash = p_hash, contrasena_en = now() WHERE a.celular = c RETURNING a.id INTO cuenta;
        IF cuenta IS NULL THEN RETURN QUERY SELECT 'verificacion_invalida', NULL::uuid; RETURN; END IF;
        DELETE FROM sesiones_residente s WHERE s.cuenta_id = cuenta;
      END IF;
      UPDATE codigos_residente k SET verificacion_sha256 = NULL, verificacion_hasta = NULL WHERE k.id = cod;
      PERFORM residente_crear_sesion(cuenta, p_token_sha, p_canal, p_vida);
      RETURN QUERY SELECT 'ok', cuenta;
    END $$`,
  // La app (canal `app`) no vence (Q-R13). La web vence a los `p_inactividad` sin uso o al llegar a `expira_en`; vencida se borra.
  `CREATE FUNCTION residente_resolver_sesion(p_token_sha text, p_canal text, p_inactividad interval)
    RETURNS TABLE (sesion_id uuid, cuenta_id uuid, celular text, titulares jsonb, titular_activo_id uuid) ${definer} AS $$
    ${conflicto}
    DECLARE s sesiones_residente%ROWTYPE; c text; lista jsonb; activo uuid;
    BEGIN
      SELECT * INTO s FROM sesiones_residente x WHERE x.token_sha256 = p_token_sha AND x.canal = p_canal FOR UPDATE;
      IF NOT FOUND THEN RETURN; END IF;
      IF s.canal = 'web' AND (s.expira_en <= now() OR s.ultima_actividad <= now() - p_inactividad) THEN
        DELETE FROM sesiones_residente x WHERE x.id = s.id;
        RETURN;
      END IF;
      UPDATE sesiones_residente x SET ultima_actividad = now() WHERE x.id = s.id;
      SELECT a.celular INTO c FROM cuentas_residente a WHERE a.id = s.cuenta_id;
      SELECT COALESCE(jsonb_agg(jsonb_build_object('id', t.titular_id, 'empresaId', t.empresa_id, 'privadaId', t.privada_id,
               'privadaNombre', t.privada_nombre, 'unidad', t.unidad_clave, 'nombre', t.nombre)), '[]'::jsonb)
        INTO lista FROM residente_titulares(c) t;
      IF s.titular_activo_id IS NOT NULL AND lista @> jsonb_build_array(jsonb_build_object('id', s.titular_activo_id)) THEN
        activo := s.titular_activo_id;
      ELSIF jsonb_array_length(lista) = 1 THEN
        activo := (lista -> 0 ->> 'id')::uuid;
      END IF;
      RETURN QUERY SELECT s.id, s.cuenta_id, c, lista, activo;
    END $$`,
];

/** Las de la 1797276100000 con esos nombres (`down`). */
const nombre = (f: string) => f.slice(0, f.indexOf('('));
const SQL_VIEJAS = funciones('celular').filter((sql) => VIEJAS.some((f) => sql.startsWith(`CREATE FUNCTION ${nombre(f)}(`)));

export class ResidenteSesionWeb1797276200000 implements MigrationInterface {
  name = 'ResidenteSesionWeb1797276200000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query("ALTER TABLE sesiones_residente ADD COLUMN canal text NOT NULL DEFAULT 'app', ADD COLUMN expira_en timestamptz");
    await q.query("ALTER TABLE sesiones_residente ADD CONSTRAINT sesiones_residente_canal_ck CHECK (canal IN ('app', 'web'))");
    await q.query("ALTER TABLE sesiones_residente ADD CONSTRAINT sesiones_residente_expira_ck CHECK ((canal = 'web') = (expira_en IS NOT NULL))");
    await comoAcceso(q, async () => {
      for (const f of VIEJAS) await q.query(`DROP FUNCTION IF EXISTS ${f}`);
      for (const sql of SQL_NUEVAS) await q.query(sql);
    });
    await permisos(q, [], NUEVAS);
  }

  public async down(q: QueryRunner): Promise<void> {
    await comoAcceso(q, async () => {
      for (const f of NUEVAS) await q.query(`DROP FUNCTION IF EXISTS ${f}`);
      for (const sql of SQL_VIEJAS) await q.query(sql);
    });
    await permisos(q, [], VIEJAS);
    // Las sesiones se borran como dueño: la tabla tiene FORCE y solo política para `keyloop_acceso`.
    await q.query("ALTER TABLE sesiones_residente NO FORCE ROW LEVEL SECURITY");
    await q.query("DELETE FROM sesiones_residente WHERE canal = 'web'");
    await q.query("ALTER TABLE sesiones_residente FORCE ROW LEVEL SECURITY");
    await q.query('ALTER TABLE sesiones_residente DROP CONSTRAINT sesiones_residente_expira_ck, DROP CONSTRAINT sesiones_residente_canal_ck');
    await q.query('ALTER TABLE sesiones_residente DROP COLUMN expira_en, DROP COLUMN canal');
  }
}
