import { MigrationInterface, QueryRunner } from 'typeorm';
import { comoAcceso, definer } from '../sql-residente';

/**
 * Frase del día (spec 056, E5), una para todas las privadas:
 * - `frases_dia`: una fila por día. `keyloop_app` solo la lee, con sesión del panel. El CHECK repite la lista de `core/frase.ts`.
 * - `frase_registrar()`: lo único que escribe. SECURITY DEFINER de `keyloop_acceso`; pone la fecha de America/Mexico_City con el reloj de la base y gana la
 *   primera del día, también si está retirada.
 * `down` borra las frases: la web enseña las de reserva.
 */
const T = 'frases_dia';
const REGISTRAR = 'frase_registrar(text)';

export class FraseDelDia1797280900000 implements MigrationInterface {
  name = 'FraseDelDia1797280900000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE TABLE IF NOT EXISTS ${T} (
      fecha date NOT NULL, texto text NOT NULL, creado_en timestamptz NOT NULL DEFAULT now(), retirada_en timestamptz,
      CONSTRAINT ${T}_pk PRIMARY KEY (fecha),
      CONSTRAINT ${T}_texto_ck CHECK (char_length(texto) BETWEEN 10 AND 120 AND texto !~ '[^A-Za-z0-9ÁÉÍÓÚÜÑáéíóúüñ .,;:¡!¿?()«»…%-]'))`);
    await q.query(`ALTER TABLE ${T} ENABLE ROW LEVEL SECURITY`);
    await q.query(`ALTER TABLE ${T} FORCE ROW LEVEL SECURITY`);
    for (const p of ['lectura', 'residente_select', 'residente_insert', 'residente_update', 'residente_delete', 'acceso']) await q.query(`DROP POLICY IF EXISTS ${p} ON ${T}`);
    await q.query(`CREATE POLICY lectura ON ${T} FOR SELECT TO keyloop_app USING (app_empresa() IS NOT NULL)`);
    await q.query(`CREATE POLICY residente_select ON ${T} AS RESTRICTIVE FOR SELECT TO keyloop_app USING (NOT app_es_residente())`);
    await q.query(`CREATE POLICY residente_insert ON ${T} AS RESTRICTIVE FOR INSERT TO keyloop_app WITH CHECK (NOT app_es_residente())`);
    await q.query(`CREATE POLICY residente_update ON ${T} AS RESTRICTIVE FOR UPDATE TO keyloop_app USING (NOT app_es_residente()) WITH CHECK (NOT app_es_residente())`);
    await q.query(`CREATE POLICY residente_delete ON ${T} AS RESTRICTIVE FOR DELETE TO keyloop_app USING (NOT app_es_residente())`);
    await q.query(`CREATE POLICY acceso ON ${T} TO keyloop_acceso USING (true) WITH CHECK (true)`);
    await q.query(`GRANT SELECT ON ${T} TO keyloop_app`);
    await q.query(`GRANT SELECT, INSERT ON ${T} TO keyloop_acceso`);

    await comoAcceso(q, async () => {
      await q.query(`DROP FUNCTION IF EXISTS ${REGISTRAR}`);
      await q.query(`CREATE FUNCTION frase_registrar(p_texto text) RETURNS TABLE (fecha text, creada boolean) ${definer} AS $$
        #variable_conflict use_column
        DECLARE hoy date := (now() AT TIME ZONE 'America/Mexico_City')::date;
        BEGIN
          INSERT INTO ${T} (fecha, texto) VALUES (hoy, p_texto) ON CONFLICT (fecha) DO NOTHING;
          RETURN QUERY SELECT hoy::text, FOUND;
        END $$`);
    });
    await q.query(`REVOKE ALL ON FUNCTION ${REGISTRAR} FROM PUBLIC`);
    await q.query(`GRANT EXECUTE ON FUNCTION ${REGISTRAR} TO keyloop_app`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await comoAcceso(q, async () => {
      await q.query(`DROP FUNCTION IF EXISTS ${REGISTRAR}`);
    });
    await q.query(`DROP TABLE IF EXISTS ${T}`);
  }
}
