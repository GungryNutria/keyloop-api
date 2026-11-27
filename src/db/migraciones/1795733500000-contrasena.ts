import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Cambio de contraseña propio (DT-2). Dos funciones SECURITY DEFINER mínimas, ambas ancladas a un token de sesión
 * válido: `acceso_hash_sesion` devuelve el hash de quien tiene esa sesión (para comprobar la contraseña actual) y
 * `acceso_cambiar_contrasena` cambia la contraseña de esa misma persona, cierra sus demás sesiones y deja bitácora.
 * Funciona para cualquier rol, también para el operador (que no tiene política de actualización sobre `usuarios`).
 */
export class Contrasena1795733500000 implements MigrationInterface {
  name = 'Contrasena1795733500000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query('GRANT UPDATE (hash, actualizado_en, actualizado_por) ON usuarios TO keyloop_acceso');
    await q.query('GRANT CREATE ON SCHEMA public TO keyloop_acceso');
    await q.query('SET LOCAL ROLE keyloop_acceso');
    const definer = 'LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp';
    await q.query(`
      CREATE FUNCTION acceso_hash_sesion(p_token text, p_inactividad interval) RETURNS text ${definer} AS $$
      DECLARE h text;
      BEGIN
        SELECT u.hash INTO h FROM sesiones s JOIN usuarios u ON u.id = s.usuario_id
          WHERE s.token_sha256 = p_token AND u.activo AND s.expira_en > now() AND s.ultima_actividad > now() - p_inactividad;
        RETURN h;
      END $$`);
    await q.query(`
      CREATE FUNCTION acceso_cambiar_contrasena(p_token text, p_hash text, p_inactividad interval) RETURNS integer ${definer} AS $$
      DECLARE uid uuid; emp uuid; cerradas integer;
      BEGIN
        SELECT u.id, u.empresa_id INTO uid, emp FROM sesiones s JOIN usuarios u ON u.id = s.usuario_id
          WHERE s.token_sha256 = p_token AND u.activo AND s.expira_en > now() AND s.ultima_actividad > now() - p_inactividad;
        IF uid IS NULL THEN RETURN NULL; END IF;
        UPDATE usuarios SET hash = p_hash, actualizado_en = now(), actualizado_por = uid WHERE id = uid;
        DELETE FROM sesiones WHERE usuario_id = uid AND token_sha256 <> p_token;
        GET DIAGNOSTICS cerradas = ROW_COUNT;
        INSERT INTO bitacora (empresa_id, privada_id, usuario_id, entidad, entidad_id, accion, despues)
          VALUES (emp, NULL, uid, 'usuario', uid::text, 'cambiar_contrasena', jsonb_build_object('sesionesCerradas', cerradas));
        RETURN cerradas;
      END $$`);
    await q.query('RESET ROLE');
    await q.query('REVOKE CREATE ON SCHEMA public FROM keyloop_acceso');
    for (const f of ['acceso_hash_sesion(text, interval)', 'acceso_cambiar_contrasena(text, text, interval)']) {
      await q.query(`REVOKE ALL ON FUNCTION ${f} FROM PUBLIC`);
      await q.query(`GRANT EXECUTE ON FUNCTION ${f} TO keyloop_app`);
    }
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query('DROP FUNCTION IF EXISTS acceso_cambiar_contrasena(text, text, interval)');
    await q.query('DROP FUNCTION IF EXISTS acceso_hash_sesion(text, interval)');
    await q.query('REVOKE UPDATE (hash, actualizado_en, actualizado_por) ON usuarios FROM keyloop_acceso');
  }
}
