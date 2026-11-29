import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Endurece la app de residentes (hallazgos de la revisión del PR #16):
 * - `residente_limite_liberar`: el intento se registra ANTES de verificar la contraseña (así el tope de 5 es atómico
 *   con peticiones en paralelo) y, si la contraseña era correcta, se libera con esta función.
 * - `residente_verificacion_vigente`: comprueba, sin consumirla, que la verificación sirve; así no se calcula argon2
 *   para una verificación inventada.
 * - Índice sobre `limites_residente (en)` para la purga de filas viejas.
 */
const FUNCIONES = ['residente_limite_liberar(text)', 'residente_verificacion_vigente(text, text, text)'];

export class ResidentesEndurecer1795733800000 implements MigrationInterface {
  name = 'ResidentesEndurecer1795733800000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query('CREATE INDEX limites_residente_en_ix ON limites_residente (en)');
    await q.query('GRANT CREATE ON SCHEMA public TO keyloop_acceso');
    await q.query('SET LOCAL ROLE keyloop_acceso');
    const definer = 'LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp';
    // Quita el intento más reciente de esa llave (el que la propia petición acaba de registrar).
    await q.query(`
      CREATE FUNCTION residente_limite_liberar(p_llave text) RETURNS void ${definer} AS $$
      BEGIN
        PERFORM pg_advisory_xact_lock(hashtext(p_llave));
        DELETE FROM limites_residente l WHERE l.id = (SELECT x.id FROM limites_residente x WHERE x.llave = p_llave ORDER BY x.en DESC, x.id DESC LIMIT 1);
      END $$`);
    await q.query(`
      CREATE FUNCTION residente_verificacion_vigente(p_correo text, p_proposito text, p_verificacion_sha text) RETURNS boolean ${definer} AS $$
      BEGIN
        RETURN EXISTS (SELECT 1 FROM codigos_residente k WHERE k.correo = lower(btrim(p_correo)) AND k.proposito = p_proposito
                       AND k.verificacion_sha256 = p_verificacion_sha AND k.verificacion_hasta > now());
      END $$`);
    await q.query('RESET ROLE');
    await q.query('REVOKE CREATE ON SCHEMA public FROM keyloop_acceso');
    for (const f of FUNCIONES) {
      await q.query(`REVOKE ALL ON FUNCTION ${f} FROM PUBLIC`);
      await q.query(`GRANT EXECUTE ON FUNCTION ${f} TO keyloop_app`);
    }
  }

  public async down(q: QueryRunner): Promise<void> {
    for (const f of FUNCIONES) await q.query(`DROP FUNCTION IF EXISTS ${f}`);
    await q.query('DROP INDEX IF EXISTS limites_residente_en_ix');
  }
}
