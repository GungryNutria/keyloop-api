import { MigrationInterface, QueryRunner } from 'typeorm';
import { comoAcceso, definer } from '../sql-residente';

/**
 * Escrita a mano: la sesión de la app (canal `app`, Bearer) vence igual que la web (spec 055, R-8; decisión del Chief del 2026-12-29 que
 * revierte Q-R13): 7 días sin uso y 30 de vida máxima, los mismos parámetros que ya manda la API.
 *
 * - Las sesiones sin vencimiento (todas las de la app hasta hoy) se borran: quien las tenga entra una vez más.
 * - `sesiones_residente.expira_en` queda `NOT NULL` y sobra `sesiones_residente_expira_ck` (solo la web tenía vencimiento).
 * - `residente_crear_sesion` y `residente_resolver_sesion` dejan de distinguir el canal para vencer. Misma firma (`CREATE OR REPLACE`: conserva
 *   dueño y permisos); el canal sigue decidiendo por dónde vale el token. Las que delegan en ellas no cambian.
 *
 * `down` borra las sesiones de la app (si se les quitara el vencimiento, revivirían sin límite las que ya vencieron) y restituye el CHECK y
 * las funciones de `1797276200000-residente-sesion-web`.
 */

const conflicto = '#variable_conflict use_column';

const crearSesion = (expira: string) => `CREATE OR REPLACE FUNCTION residente_crear_sesion(p_cuenta uuid, p_token_sha text, p_canal text, p_vida interval) RETURNS void ${definer} AS $$
    DECLARE c text; ids uuid[];
    BEGIN
      SELECT a.celular INTO c FROM cuentas_residente a WHERE a.id = p_cuenta;
      SELECT array_agg(t.titular_id) INTO ids FROM residente_titulares(c) t;
      INSERT INTO sesiones_residente (cuenta_id, token_sha256, titular_activo_id, canal, expira_en)
        VALUES (p_cuenta, p_token_sha, CASE WHEN cardinality(ids) = 1 THEN ids[1] END, p_canal, ${expira});
    END $$`;

const resolverSesion = (vencida: string) => `CREATE OR REPLACE FUNCTION residente_resolver_sesion(p_token_sha text, p_canal text, p_inactividad interval)
    RETURNS TABLE (sesion_id uuid, cuenta_id uuid, celular text, titulares jsonb, titular_activo_id uuid) ${definer} AS $$
    ${conflicto}
    DECLARE s sesiones_residente%ROWTYPE; c text; lista jsonb; activo uuid;
    BEGIN
      SELECT * INTO s FROM sesiones_residente x WHERE x.token_sha256 = p_token_sha AND x.canal = p_canal FOR UPDATE;
      IF NOT FOUND THEN RETURN; END IF;
      IF ${vencida} THEN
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
    END $$`;

/** Como dueño: la tabla tiene FORCE y solo política para `keyloop_acceso`; sin esto el DELETE no vería filas. */
async function borrarSesiones(q: QueryRunner, donde: string): Promise<void> {
  await q.query('ALTER TABLE sesiones_residente NO FORCE ROW LEVEL SECURITY');
  await q.query(`DELETE FROM sesiones_residente WHERE ${donde}`);
  await q.query('ALTER TABLE sesiones_residente FORCE ROW LEVEL SECURITY');
}

export class SesionAppVence1797280600000 implements MigrationInterface {
  name = 'SesionAppVence1797280600000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query('ALTER TABLE sesiones_residente DROP CONSTRAINT sesiones_residente_expira_ck');
    await borrarSesiones(q, 'expira_en IS NULL');
    await q.query('ALTER TABLE sesiones_residente ALTER COLUMN expira_en SET NOT NULL');
    await comoAcceso(q, async () => {
      await q.query(crearSesion('now() + p_vida'));
      await q.query(resolverSesion('s.expira_en <= now() OR s.ultima_actividad <= now() - p_inactividad'));
    });
  }

  public async down(q: QueryRunner): Promise<void> {
    await comoAcceso(q, async () => {
      await q.query(crearSesion("CASE WHEN p_canal = 'web' THEN now() + p_vida END"));
      await q.query(resolverSesion("s.canal = 'web' AND (s.expira_en <= now() OR s.ultima_actividad <= now() - p_inactividad)"));
    });
    await borrarSesiones(q, "canal = 'app'");
    await q.query('ALTER TABLE sesiones_residente ALTER COLUMN expira_en DROP NOT NULL');
    await q.query("ALTER TABLE sesiones_residente ADD CONSTRAINT sesiones_residente_expira_ck CHECK ((canal = 'web') = (expira_en IS NOT NULL))");
  }
}
