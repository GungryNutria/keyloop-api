import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Primer operador SaaS (producción): `acceso_crear_operador` es una función SECURITY DEFINER mínima que solo ejecuta el
 * rol que corre las migraciones (no `keyloop_app`). Crea el usuario operador si no existe y deja entrada en la bitácora,
 * cuyo `empresa_id` ahora puede ser nulo para eventos de la plataforma. La empresa y su administrador los crea después el
 * operador desde la app.
 */
export class Operador1795733400000 implements MigrationInterface {
  name = 'Operador1795733400000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query('ALTER TABLE bitacora ALTER COLUMN empresa_id DROP NOT NULL');
    await q.query('GRANT INSERT ON usuarios TO keyloop_acceso');
    await q.query('GRANT INSERT ON bitacora TO keyloop_acceso');
    await q.query('GRANT USAGE ON SEQUENCE bitacora_id_seq TO keyloop_acceso');
    await q.query('CREATE POLICY acceso_operador ON bitacora FOR INSERT TO keyloop_acceso WITH CHECK (true)');
    // El operador ve los eventos de la plataforma que no pertenecen a ninguna empresa.
    await q.query('CREATE POLICY operador_lee_plataforma ON bitacora FOR SELECT TO keyloop_app USING (app_es_operador() AND empresa_id IS NULL)');

    await q.query('GRANT CREATE ON SCHEMA public TO keyloop_acceso');
    await q.query('SET LOCAL ROLE keyloop_acceso');
    await q.query(`
      CREATE FUNCTION acceso_crear_operador(p_usuario text, p_nombre text, p_hash text) RETURNS boolean
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
      DECLARE nuevo uuid;
      BEGIN
        IF EXISTS (SELECT 1 FROM usuarios u WHERE u.usuario = lower(p_usuario)) THEN
          RETURN false;
        END IF;
        INSERT INTO usuarios (empresa_id, usuario, nombre, rol, hash) VALUES (NULL, lower(p_usuario), p_nombre, 'operador', p_hash) RETURNING id INTO nuevo;
        INSERT INTO bitacora (empresa_id, privada_id, usuario_id, entidad, entidad_id, accion, despues)
          VALUES (NULL, NULL, nuevo, 'usuario', nuevo::text, 'crear_operador', jsonb_build_object('usuario', lower(p_usuario), 'rol', 'operador'));
        RETURN true;
      END $$`);
    await q.query('RESET ROLE');
    await q.query('REVOKE CREATE ON SCHEMA public FROM keyloop_acceso');
    await q.query('REVOKE ALL ON FUNCTION acceso_crear_operador(text, text, text) FROM PUBLIC');
    await q.query('GRANT EXECUTE ON FUNCTION acceso_crear_operador(text, text, text) TO CURRENT_USER');
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query('DROP FUNCTION IF EXISTS acceso_crear_operador(text, text, text)');
    await q.query('DROP POLICY IF EXISTS operador_lee_plataforma ON bitacora');
    await q.query('DROP POLICY IF EXISTS acceso_operador ON bitacora');
    await q.query('REVOKE INSERT ON usuarios, bitacora FROM keyloop_acceso');
  }
}
