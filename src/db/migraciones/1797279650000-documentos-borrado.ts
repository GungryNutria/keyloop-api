import { MigrationInterface, QueryRunner } from 'typeorm';
import { comoAcceso, definer } from '../sql-residente';

/**
 * Borrado programado de documentos (spec 045, G6), con el patrón de los recordatorios (021) y del barrido de pagos (020):
 * - `documentos_privadas()`: las privadas que recorre la tarea, también las inactivas (sus archivos vencen igual). SECURITY DEFINER de
 *   `keyloop_acceso`: solo ids. Lo demás lo lee y escribe la tarea con el contexto de cada privada.
 * - `documentos_borrado_latido`: la última corrida y su conteo. Lo escribe solo `documentos_borrado_latir()`; el panel lo lee para avisar.
 * - La bitácora admite el autor `documentos`.
 * - Índice de lo que falta borrar del almacén.
 */
const L = 'documentos_borrado_latido';
const PRIVADAS = 'documentos_privadas()';
const LATIR = 'documentos_borrado_latir(jsonb)';

export class DocumentosBorrado1797279650000 implements MigrationInterface {
  name = 'DocumentosBorrado1797279650000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query("CREATE INDEX IF NOT EXISTS documentos_titular_por_borrar ON documentos_titular (privada_id, id) WHERE estado <> 'activo' AND objeto_borrado_en IS NULL");
    await q.query('ALTER TABLE bitacora DROP CONSTRAINT IF EXISTS bitacora_autor_sistema_ck');
    await q.query("ALTER TABLE bitacora ADD CONSTRAINT bitacora_autor_sistema_ck CHECK (autor_sistema IS NULL OR autor_sistema IN ('migracion', 'recordatorios', 'pasarela', 'documentos'))");

    await q.query(`CREATE TABLE IF NOT EXISTS ${L} (
      id smallint NOT NULL DEFAULT 1, corrida_en timestamptz NOT NULL, resumen jsonb NOT NULL DEFAULT '{}',
      CONSTRAINT ${L}_pk PRIMARY KEY (id), CONSTRAINT ${L}_una_ck CHECK (id = 1))`);
    await q.query(`ALTER TABLE ${L} ENABLE ROW LEVEL SECURITY`);
    await q.query(`ALTER TABLE ${L} FORCE ROW LEVEL SECURITY`);
    for (const p of ['lectura', 'residente_select', 'residente_insert', 'residente_update', 'residente_delete', 'acceso']) await q.query(`DROP POLICY IF EXISTS ${p} ON ${L}`);
    await q.query(`CREATE POLICY lectura ON ${L} FOR SELECT TO keyloop_app USING (app_empresa() IS NOT NULL)`);
    await q.query(`CREATE POLICY residente_select ON ${L} AS RESTRICTIVE FOR SELECT TO keyloop_app USING (NOT app_es_residente())`);
    await q.query(`CREATE POLICY residente_insert ON ${L} AS RESTRICTIVE FOR INSERT TO keyloop_app WITH CHECK (NOT app_es_residente())`);
    await q.query(`CREATE POLICY residente_update ON ${L} AS RESTRICTIVE FOR UPDATE TO keyloop_app USING (NOT app_es_residente()) WITH CHECK (NOT app_es_residente())`);
    await q.query(`CREATE POLICY residente_delete ON ${L} AS RESTRICTIVE FOR DELETE TO keyloop_app USING (NOT app_es_residente())`);
    await q.query(`CREATE POLICY acceso ON ${L} TO keyloop_acceso USING (true) WITH CHECK (true)`);
    await q.query(`GRANT SELECT ON ${L} TO keyloop_app`);
    await q.query(`GRANT SELECT, INSERT, UPDATE ON ${L} TO keyloop_acceso`);

    await comoAcceso(q, async () => {
      await q.query(`DROP FUNCTION IF EXISTS ${PRIVADAS}`);
      await q.query(`CREATE FUNCTION ${PRIVADAS} RETURNS TABLE (empresa_id uuid, privada_id uuid) STABLE ${definer} AS $$
        BEGIN RETURN QUERY SELECT p.empresa_id, p.id FROM privadas p ORDER BY p.id; END $$`);
      await q.query(`DROP FUNCTION IF EXISTS ${LATIR}`);
      await q.query(`CREATE FUNCTION documentos_borrado_latir(p_resumen jsonb) RETURNS void ${definer} AS $$
        BEGIN
          INSERT INTO ${L} (id, corrida_en, resumen) VALUES (1, now(), COALESCE(p_resumen, '{}'))
            ON CONFLICT (id) DO UPDATE SET corrida_en = EXCLUDED.corrida_en, resumen = EXCLUDED.resumen;
        END $$`);
    });
    for (const f of [PRIVADAS, LATIR]) {
      await q.query(`REVOKE ALL ON FUNCTION ${f} FROM PUBLIC`);
      await q.query(`GRANT EXECUTE ON FUNCTION ${f} TO keyloop_app`);
    }
  }

  public async down(q: QueryRunner): Promise<void> {
    await comoAcceso(q, async () => {
      for (const f of [PRIVADAS, LATIR]) await q.query(`DROP FUNCTION IF EXISTS ${f}`);
    });
    await q.query(`DROP TABLE IF EXISTS ${L}`);
    await q.query('DROP INDEX IF EXISTS documentos_titular_por_borrar');
    // La bitácora es de solo inserción: el autor `documentos` se queda admitido, para no chocar con lo ya escrito.
  }
}
