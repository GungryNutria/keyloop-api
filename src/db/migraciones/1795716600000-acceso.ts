import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Escrita a mano: funciones SECURITY DEFINER mínimas para entrar y resolver la sesión antes de tener contexto
 * (con RLS forzado, `usuarios`, `sesiones` e `intentos_acceso` no se pueden leer sin contexto). Las funciones
 * pertenecen a `keyloop_acceso` (NOLOGIN), el único rol con política sobre esas tablas. Cada una recibe un
 * dato exacto (usuario o token) y devuelve solo lo de esa fila; la app no puede leer las tablas directamente.
 * También da al operador la bitácora de las altas de empresas y privadas.
 */
const PUBLICAS = [
  'acceso_buscar_usuario(text)',
  'acceso_bloqueo(text, interval)',
  'acceso_registrar_intento(text, boolean)',
  'acceso_crear_sesion(uuid, text, uuid, interval)',
  'acceso_resolver_sesion(text, interval)',
  'acceso_fijar_privada(text, uuid)',
  'acceso_cerrar_sesion(text)',
];
const TABLAS = ['usuarios', 'usuario_privadas', 'privadas', 'sesiones', 'intentos_acceso'];

export class Acceso1795716600000 implements MigrationInterface {
  name = 'Acceso1795716600000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query("DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'keyloop_acceso') THEN CREATE ROLE keyloop_acceso NOLOGIN; END IF; END $$");
    await q.query('GRANT keyloop_acceso TO CURRENT_USER WITH SET TRUE');
    await q.query('GRANT USAGE, CREATE ON SCHEMA public TO keyloop_acceso');
    await q.query('GRANT SELECT ON usuarios, usuario_privadas, privadas TO keyloop_acceso');
    await q.query('GRANT SELECT, INSERT, UPDATE, DELETE ON sesiones TO keyloop_acceso');
    await q.query('GRANT SELECT, INSERT, DELETE ON intentos_acceso TO keyloop_acceso');
    await q.query('GRANT USAGE ON SEQUENCE intentos_acceso_id_seq TO keyloop_acceso');
    for (const t of TABLAS) await q.query(`CREATE POLICY acceso ON ${t} TO keyloop_acceso USING (true) WITH CHECK (true)`);

    const definer = 'LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp';
    await q.query('SET LOCAL ROLE keyloop_acceso');

    // Interna: las privadas que puede usar un usuario (administrador: las activas de su empresa; otros: las asignadas).
    await q.query(`
      CREATE FUNCTION acceso_privadas_permitidas(p_usuario uuid) RETURNS uuid[] ${definer} AS $$
      DECLARE r uuid[];
      BEGIN
        SELECT CASE
          WHEN u.rol = 'administrador' THEN COALESCE((SELECT array_agg(p.id) FROM privadas p WHERE p.empresa_id = u.empresa_id AND p.estado = 'activa'), '{}')
          WHEN u.rol IN ('supervisor', 'cajero') THEN COALESCE((SELECT array_agg(up.privada_id) FROM usuario_privadas up JOIN privadas p ON p.id = up.privada_id WHERE up.usuario_id = u.id AND p.estado = 'activa'), '{}')
          ELSE '{}'::uuid[] END
        INTO r FROM usuarios u WHERE u.id = p_usuario;
        RETURN COALESCE(r, '{}');
      END $$`);

    await q.query(`
      CREATE FUNCTION acceso_buscar_usuario(p_usuario text)
      RETURNS TABLE (id uuid, empresa_id uuid, rol text, nombre text, hash text, activo boolean, privadas uuid[]) ${definer} AS $$
      BEGIN
        RETURN QUERY SELECT u.id, u.empresa_id, u.rol, u.nombre, u.hash, u.activo, acceso_privadas_permitidas(u.id)
                     FROM usuarios u WHERE u.usuario = lower(p_usuario);
      END $$`);

    // Intentos fallidos desde el último acceso exitoso, dentro de la ventana.
    await q.query(`
      CREATE FUNCTION acceso_bloqueo(p_usuario text, p_ventana interval) RETURNS TABLE (fallidos integer, ultimo timestamptz) ${definer} AS $$
      BEGIN
        RETURN QUERY SELECT count(*)::integer, max(i.en) FROM intentos_acceso i
          WHERE i.usuario = lower(p_usuario) AND NOT i.exito AND i.en > now() - p_ventana
            AND i.en > COALESCE((SELECT max(x.en) FROM intentos_acceso x WHERE x.usuario = lower(p_usuario) AND x.exito), '-infinity');
      END $$`);

    await q.query(`
      CREATE FUNCTION acceso_registrar_intento(p_usuario text, p_exito boolean) RETURNS void ${definer} AS $$
      BEGIN
        DELETE FROM intentos_acceso WHERE en < now() - interval '2 days';
        INSERT INTO intentos_acceso (usuario, exito) VALUES (lower(p_usuario), p_exito);
      END $$`);

    await q.query(`
      CREATE FUNCTION acceso_crear_sesion(p_usuario uuid, p_token text, p_privada uuid, p_vida interval) RETURNS void ${definer} AS $$
      BEGIN
        DELETE FROM sesiones WHERE expira_en < now();
        IF p_privada IS NOT NULL AND NOT (p_privada = ANY(acceso_privadas_permitidas(p_usuario))) THEN
          RAISE EXCEPTION 'Privada no permitida para el usuario' USING ERRCODE = '42501';
        END IF;
        INSERT INTO sesiones (empresa_id, usuario_id, token_sha256, privada_activa_id, expira_en)
          SELECT u.empresa_id, u.id, p_token, p_privada, now() + p_vida FROM usuarios u WHERE u.id = p_usuario AND u.activo;
      END $$`);

    // Valida vida máxima, inactividad y usuario activo; marca la actividad; la privada activa solo si sigue permitida.
    await q.query(`
      CREATE FUNCTION acceso_resolver_sesion(p_token text, p_inactividad interval)
      RETURNS TABLE (sesion_id uuid, usuario_id uuid, empresa_id uuid, rol text, nombre text, privadas uuid[], privada_activa_id uuid) ${definer} AS $$
      BEGIN
        RETURN QUERY
        UPDATE sesiones s SET ultima_actividad = now()
        FROM usuarios u
        WHERE s.token_sha256 = p_token AND u.id = s.usuario_id AND u.activo
          AND s.expira_en > now() AND s.ultima_actividad > now() - p_inactividad
        RETURNING s.id, u.id, u.empresa_id, u.rol, u.nombre, acceso_privadas_permitidas(u.id),
          CASE WHEN s.privada_activa_id = ANY(acceso_privadas_permitidas(u.id)) THEN s.privada_activa_id END;
      END $$`);

    await q.query(`
      CREATE FUNCTION acceso_fijar_privada(p_token text, p_privada uuid) RETURNS boolean ${definer} AS $$
      DECLARE n integer;
      BEGIN
        UPDATE sesiones s SET privada_activa_id = p_privada FROM usuarios u
        WHERE s.token_sha256 = p_token AND u.id = s.usuario_id AND p_privada = ANY(acceso_privadas_permitidas(u.id));
        GET DIAGNOSTICS n = ROW_COUNT;
        RETURN n > 0;
      END $$`);

    await q.query(`
      CREATE FUNCTION acceso_cerrar_sesion(p_token text) RETURNS void ${definer} AS $$
      BEGIN DELETE FROM sesiones WHERE token_sha256 = p_token; END $$`);

    await q.query('RESET ROLE');
    await q.query('REVOKE CREATE ON SCHEMA public FROM keyloop_acceso');
    await q.query('REVOKE ALL ON FUNCTION acceso_privadas_permitidas(uuid) FROM PUBLIC');
    for (const f of PUBLICAS) {
      await q.query(`REVOKE ALL ON FUNCTION ${f} FROM PUBLIC`);
      await q.query(`GRANT EXECUTE ON FUNCTION ${f} TO keyloop_app`);
    }

    // El operador deja bitácora de las altas de empresas y privadas (sin ver nada de la operación).
    await q.query("CREATE POLICY operador_crea ON bitacora FOR INSERT TO keyloop_app WITH CHECK (app_es_operador() AND entidad IN ('empresa', 'privada'))");
    await q.query("CREATE POLICY operador_lee ON bitacora FOR SELECT TO keyloop_app USING (app_es_operador() AND entidad IN ('empresa', 'privada'))");
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query('DROP POLICY IF EXISTS operador_lee ON bitacora');
    await q.query('DROP POLICY IF EXISTS operador_crea ON bitacora');
    for (const f of [...PUBLICAS].reverse()) await q.query(`DROP FUNCTION IF EXISTS ${f}`);
    await q.query('DROP FUNCTION IF EXISTS acceso_privadas_permitidas(uuid)');
    for (const t of TABLAS) await q.query(`DROP POLICY IF EXISTS acceso ON ${t}`);
    await q.query('REVOKE ALL ON usuarios, usuario_privadas, privadas, sesiones, intentos_acceso FROM keyloop_acceso');
    await q.query('REVOKE ALL ON SEQUENCE intentos_acceso_id_seq FROM keyloop_acceso');
    await q.query('REVOKE ALL ON SCHEMA public FROM keyloop_acceso');
  }
}
