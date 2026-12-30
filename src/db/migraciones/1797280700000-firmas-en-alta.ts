import { MigrationInterface, QueryRunner } from 'typeorm';
import { comoAcceso, definer } from '../sql-residente';

/**
 * Firmas en el alta (spec 050, F2): el aviso y el reglamento se firman antes de que exista el titular.
 * - `firmas_titular`, `firmas_impresiones` y `enlaces_firma`: `titular_id` deja de ser obligatorio y llevan `alta_id`, la ancla en la que se hicieron
 *   (se conserva al ligarlas).
 * - `firmas_inmutables()` (D6): la evidencia sigue siendo intocable, también para el dueño, con dos excepciones: pasar `titular_id` de nulo a un id, con
 *   el resto de la fila idéntico byte por byte, y borrar una fila que nadie ligó. Lo ligado nunca cambia ni se borra. `TRUNCATE`, nunca.
 *   `keyloop_app` solo puede escribir esa columna y sigue sin `DELETE`.
 * - `altas_en_espera_borrar_firmas()`: la purga. SECURITY DEFINER de `keyloop_acceso`; borra las firmas e impresiones sin ligar de anclas ya vencidas de
 *   las privadas del contexto, y nada más.
 * - `enlace_firma_resolver()`: devuelve además `alta_id`; un código de un alta deja de servir al ligarla o al vencer la ancla.
 * - `documentos_titular_espera_uq` ya no cuenta los firmados: si cambian el nombre o la unidad se firma otra vez y el anterior queda en espera.
 * `down` falla con 55000 si algo se firmó, se imprimió o se pidió en un alta.
 */
const TABLAS = ['firmas_impresiones', 'firmas_titular'];
const CON_ALTA = [...TABLAS, 'enlaces_firma'];
const E = 'enlaces_firma';
const D = 'documentos_titular';
const RESOLVER = 'enlace_firma_resolver(text, interval)';
const BORRAR = 'altas_en_espera_borrar_firmas(uuid, uuid[])';
const INMUTABLES = "RAISE EXCEPTION 'La evidencia de una firma es de solo inserción' USING ERRCODE = '42501'";

/** La de `1797279800000-enlaces-firma` con `alta` en falso. */
const resolver = (alta: boolean) => `CREATE FUNCTION enlace_firma_resolver(p_token_sha text, p_gracia interval)
  RETURNS TABLE (enlace_id uuid, empresa_id uuid, privada_id uuid, titular_id uuid, usuario_id uuid, terminado boolean${alta ? ', alta_id uuid' : ''}) STABLE ${definer} AS $$
  #variable_conflict use_column
  BEGIN
    RETURN QUERY SELECT e.id, e.empresa_id, e.privada_id, e.titular_id, e.creado_por, e.terminado_en IS NOT NULL${alta ? ', e.alta_id' : ''} FROM ${E} e
      JOIN usuarios u ON u.id = e.creado_por AND u.activo
      ${alta ? 'LEFT JOIN titulares t ON t.id = e.titular_id LEFT JOIN altas_en_espera a ON a.id = e.alta_id' : "JOIN titulares t ON t.id = e.titular_id AND t.estado <> 'baja'"}
      WHERE e.token_sha256 = p_token_sha AND (e.cancelado_en IS NULL OR e.terminado_en IS NOT NULL) AND e.expira_en > now() - p_gracia AND e.privada_id = ANY(acceso_privadas_permitidas(e.creado_por))${alta ? `
        AND (t.estado <> 'baja' OR (e.titular_id IS NULL AND a.titular_id IS NULL AND a.expira_en > now()))` : ''};
  END $$`;

export class FirmasEnAlta1797280700000 implements MigrationInterface {
  name = 'FirmasEnAlta1797280700000';

  public async up(q: QueryRunner): Promise<void> {
    for (const t of CON_ALTA) {
      await q.query(`ALTER TABLE ${t} ALTER COLUMN titular_id DROP NOT NULL`);
      await q.query(`ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS alta_id uuid`);
      for (const c of [`${t}_alta_fk`, `${t}_dueno_ck`]) await q.query(`ALTER TABLE ${t} DROP CONSTRAINT IF EXISTS ${c}`);
      await q.query(`ALTER TABLE ${t} ADD CONSTRAINT ${t}_alta_fk FOREIGN KEY (privada_id, alta_id) REFERENCES altas_en_espera (privada_id, id)`);
      await q.query(`ALTER TABLE ${t} ADD CONSTRAINT ${t}_dueno_ck CHECK (titular_id IS NOT NULL OR alta_id IS NOT NULL)`);
    }
    // La caja consulta la lista del alta cada pocos segundos mientras espera al celular.
    for (const t of TABLAS) await q.query(`CREATE INDEX IF NOT EXISTS ${t}_alta ON ${t} (alta_id) WHERE alta_id IS NOT NULL`);
    await q.query(`CREATE UNIQUE INDEX IF NOT EXISTS ${E}_vivo_alta_uq ON ${E} (alta_id) WHERE cancelado_en IS NULL AND alta_id IS NOT NULL`);
    await q.query(`DROP INDEX IF EXISTS ${D}_espera_uq`);
    await q.query(`CREATE UNIQUE INDEX ${D}_espera_uq ON ${D} (privada_id, alta_id, clase) WHERE estado = 'en_espera' AND clase <> 'adicional' AND origen <> 'firma'`);

    // `*=` compara los bytes de la fila: ni siquiera pasa un 1 por un 1.0 en el trazo. El `search_path` fijo evita que alguien cambie el operador.
    await q.query(`CREATE OR REPLACE FUNCTION firmas_inmutables() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
      DECLARE ligada record;
      BEGIN
        IF TG_OP = 'DELETE' AND OLD.titular_id IS NULL THEN RETURN OLD; END IF;
        IF TG_OP = 'UPDATE' AND OLD.titular_id IS NULL AND NEW.titular_id IS NOT NULL THEN
          ligada := OLD;
          ligada.titular_id := NEW.titular_id;
          IF NEW *= ligada THEN RETURN NEW; END IF;
        END IF;
        ${INMUTABLES};
      END $$`);
    await q.query(`GRANT UPDATE (titular_id) ON ${TABLAS.join(', ')} TO keyloop_app`);
    await q.query(`GRANT SELECT (alta_id) ON ${E} TO keyloop_app`);

    for (const t of TABLAS) {
      for (const p of ['acceso', 'acceso_purga']) await q.query(`DROP POLICY IF EXISTS ${p} ON ${t}`);
      await q.query(`CREATE POLICY acceso ON ${t} FOR SELECT TO keyloop_acceso USING (titular_id IS NULL)`);
      await q.query(`CREATE POLICY acceso_purga ON ${t} FOR DELETE TO keyloop_acceso USING (titular_id IS NULL)`);
      await q.query(`GRANT SELECT (id, privada_id, titular_id, alta_id), DELETE ON ${t} TO keyloop_acceso`);
    }
    await q.query('GRANT SELECT (id, titular_id) ON altas_en_espera TO keyloop_acceso');
    await comoAcceso(q, async () => {
      await q.query(`DROP FUNCTION IF EXISTS ${RESOLVER}`);
      await q.query(resolver(true));
      await q.query(`DROP FUNCTION IF EXISTS ${BORRAR}`);
      // Primero las firmas: apuntan a la impresión que se firmó en papel.
      await q.query(`CREATE FUNCTION altas_en_espera_borrar_firmas(p_privada uuid, p_altas uuid[]) RETURNS integer ${definer} AS $$
        DECLARE vencidas uuid[]; borradas integer;
        BEGIN
          IF app_es_residente() OR NOT COALESCE(p_privada = ANY(app_privadas()), false) THEN RETURN 0; END IF;
          SELECT array_agg(a.id) INTO vencidas FROM altas_en_espera a WHERE a.privada_id = p_privada AND a.id = ANY(p_altas) AND a.expira_en <= now();
          DELETE FROM firmas_titular f WHERE f.privada_id = p_privada AND f.alta_id = ANY(vencidas) AND f.titular_id IS NULL;
          GET DIAGNOSTICS borradas = ROW_COUNT;
          DELETE FROM firmas_impresiones i WHERE i.privada_id = p_privada AND i.alta_id = ANY(vencidas) AND i.titular_id IS NULL;
          RETURN borradas;
        END $$`);
    });
    for (const f of [RESOLVER, BORRAR]) {
      await q.query(`REVOKE ALL ON FUNCTION ${f} FROM PUBLIC`);
      await q.query(`GRANT EXECUTE ON FUNCTION ${f} TO keyloop_app`);
    }
  }

  public async down(q: QueryRunner): Promise<void> {
    // Con FORCE el dueño no ve filas: se quita para comprobar, en el mismo DO (si falla, se revierte con él).
    await q.query(`DO $$ DECLARE hay boolean; t text; BEGIN
      IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'firmas_titular' AND column_name = 'alta_id') THEN
        FOREACH t IN ARRAY ARRAY['${CON_ALTA.join("', '")}'] LOOP
          EXECUTE format('ALTER TABLE %I NO FORCE ROW LEVEL SECURITY', t);
          EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I WHERE alta_id IS NOT NULL OR titular_id IS NULL)', t) INTO hay;
          IF hay THEN RAISE EXCEPTION 'Hay firmas hechas en un alta: no se revierte la migración' USING ERRCODE = '55000'; END IF;
          EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
        END LOOP;
      END IF;
    END $$`);
    await comoAcceso(q, async () => {
      await q.query(`DROP FUNCTION IF EXISTS ${BORRAR}`);
      await q.query(`DROP FUNCTION IF EXISTS ${RESOLVER}`);
      await q.query(resolver(false));
    });
    await q.query(`REVOKE ALL ON FUNCTION ${RESOLVER} FROM PUBLIC`);
    await q.query(`GRANT EXECUTE ON FUNCTION ${RESOLVER} TO keyloop_app`);
    await q.query('REVOKE SELECT (id, titular_id) ON altas_en_espera FROM keyloop_acceso');
    await q.query(`REVOKE UPDATE (titular_id) ON ${TABLAS.join(', ')} FROM keyloop_app`);
    await q.query(`CREATE OR REPLACE FUNCTION firmas_inmutables() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN ${INMUTABLES}; END $$`);
    for (const t of TABLAS) {
      for (const p of ['acceso', 'acceso_purga']) await q.query(`DROP POLICY IF EXISTS ${p} ON ${t}`);
      await q.query(`REVOKE ALL ON ${t} FROM keyloop_acceso`);
    }
    await q.query(`DROP INDEX IF EXISTS ${D}_espera_uq`);
    await q.query(`CREATE UNIQUE INDEX ${D}_espera_uq ON ${D} (privada_id, alta_id, clase) WHERE estado = 'en_espera' AND clase <> 'adicional'`);
    for (const t of CON_ALTA) {
      await q.query(`ALTER TABLE ${t} DROP CONSTRAINT IF EXISTS ${t}_dueno_ck`);
      await q.query(`ALTER TABLE ${t} DROP CONSTRAINT IF EXISTS ${t}_alta_fk`);
      await q.query(`ALTER TABLE ${t} DROP COLUMN IF EXISTS alta_id`);
      await q.query(`ALTER TABLE ${t} ALTER COLUMN titular_id SET NOT NULL`);
    }
  }
}
