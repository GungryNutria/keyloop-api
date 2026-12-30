import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Corregir cortes cerrados (spec 057, E1). No toca ninguna cifra de los cierres que ya existen.
 * - `cierres_caja` conserva el valor vigente: `correccion_centavos` y `correccion_desglose` (acumulados, con signo) entran en el saldo a continuar;
 *   `saldo_inicial_correccion_centavos` es lo que el saldo inicial cambió por corregir el corte anterior. `version` sube con cada UPDATE.
 * - Trigger `cierres_caja_congelado`: de un corte cerrado solo cambian el ajuste, la corrección, el saldo y lo que sale del saldo inicial; lo demás
 *   (fecha, contado, retiro, observaciones, `resumen`…) y cualquier columna nueva quedan fijos. Corregir es solo del administrador, y el saldo inicial
 *   con el que se cerró (inicial − su corrección) nunca cambia.
 * - `cierres_correcciones`: una fila por corrección, con las cifras de antes. Solo altas y solo del administrador. El dueño sí puede borrarlas
 *   (`scripts/limpieza-privada.sql`).
 * `down` falla con 55000 si ya hay correcciones: perdería dinero registrado.
 */
const C = 'cierres_correcciones';
const OBSERVACIONES = "(observaciones IS NULL OR (btrim(observaciones) <> '' AND char_length(observaciones) <= 300))";
/** Fijo aquí y no importado de `core/denominaciones.ts`: una migración aplicada no cambia. */
const LLAVES = [100000, 50000, 20000, 10000, 5000, 2000, 1000, 500, 200, 100, 50].map((x) => `'${x}'`).join(', ');
const lista = (xs: string[]): string => xs.map((x) => `'${x}'`).join(', ');
/** Solo del administrador. */
const DE_CORREGIR = ['saldo_inicial_centavos', 'saldo_inicial_correccion_centavos', 'correccion_centavos', 'correccion_desglose'];
const CAMBIAN = [
  ...DE_CORREGIR, 'esperado_centavos', 'diferencia_centavos', 'saldo_a_continuar_centavos', 'ajuste_saldo_centavos', 'ajuste_desglose', 'motivo_ajuste', 'ajuste_solicitado_por',
  'ajuste_autorizo_por', 'ajustado_en', 'version', 'actualizado_en', 'actualizado_por',
];

const cambiarCheck = async (q: QueryRunner, nombre: string, expresion: string): Promise<void> => {
  await q.query(`ALTER TABLE cierres_caja DROP CONSTRAINT IF EXISTS ${nombre}`);
  await q.query(`ALTER TABLE cierres_caja ADD CONSTRAINT ${nombre} CHECK (${expresion})`);
};

export class CorregirCortes1797281100000 implements MigrationInterface {
  name = 'CorregirCortes1797281100000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE cierres_caja ADD COLUMN IF NOT EXISTS version int NOT NULL DEFAULT 1, ADD COLUMN IF NOT EXISTS correccion_centavos bigint NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS correccion_desglose jsonb, ADD COLUMN IF NOT EXISTS saldo_inicial_correccion_centavos bigint NOT NULL DEFAULT 0`);
    // Como la de tres argumentos (spec 053), con la corrección: ninguna denominación queda en negativo contando todo.
    await q.query(`CREATE OR REPLACE FUNCTION desglose_alcanza(contado jsonb, retiro jsonb, ajuste jsonb, correccion jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
      SELECT bool_and(c >= r AND c - r + a + x >= 0) FROM (
        SELECT coalesce((contado ->> k)::numeric, 0) AS c, coalesce((retiro ->> k)::numeric, 0) AS r, coalesce((ajuste ->> k)::numeric, 0) AS a, coalesce((correccion ->> k)::numeric, 0) AS x
        FROM unnest(ARRAY[${LLAVES}]) AS k) y $$`);
    await cambiarCheck(q, 'cierres_caja_saldo_a_continuar_ck', 'saldo_a_continuar_centavos = saldo_calculado_centavos + ajuste_saldo_centavos + correccion_centavos');
    // Un corte sin desglose no se corrige ni recibe la corrección del anterior: su saldo sale del esperado. Va antes, por nombre, que `…_desglose_saldo_ck`.
    await cambiarCheck(q, 'cierres_caja_correccion_ck', `CASE WHEN contado_desglose IS NULL OR correccion_desglose IS NULL THEN correccion_centavos = 0 AND correccion_desglose IS NULL
        ELSE coalesce(suma_desglose(correccion_desglose, true) = correccion_centavos, false) END
      AND (contado_desglose IS NOT NULL OR saldo_inicial_correccion_centavos = 0)`);
    await cambiarCheck(q, 'cierres_caja_desglose_saldo_ck', 'contado_desglose IS NULL OR coalesce(desglose_alcanza(contado_desglose, retiro_desglose, ajuste_desglose, correccion_desglose), false)');
    // Las observaciones se pidieron por la diferencia con la que se cerró.
    const diferencia = 'diferencia_centavos + saldo_inicial_correccion_centavos';
    await cambiarCheck(q, 'cierres_caja_observaciones_ck', `${OBSERVACIONES}
      AND (${diferencia} = 0 OR observaciones IS NOT NULL OR (contado_desglose IS NOT NULL AND abs(${diferencia}) < 50))`);

    await q.query(`CREATE OR REPLACE FUNCTION cierres_caja_congelado() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
      DECLARE
        viejo jsonb := to_jsonb(OLD);
        nuevo jsonb := to_jsonb(NEW);
      BEGIN
        IF nuevo - ARRAY[${lista(CAMBIAN)}] IS DISTINCT FROM viejo - ARRAY[${lista(CAMBIAN)}]
          OR NEW.saldo_inicial_centavos - NEW.saldo_inicial_correccion_centavos <> OLD.saldo_inicial_centavos - OLD.saldo_inicial_correccion_centavos THEN
          RAISE EXCEPTION 'Lo que se guardó al cerrar un corte no cambia' USING ERRCODE = '42501';
        END IF;
        IF NOT app_es_administrador() AND EXISTS (SELECT 1 FROM unnest(ARRAY[${lista(DE_CORREGIR)}]) AS k WHERE nuevo -> k IS DISTINCT FROM viejo -> k) THEN
          RAISE EXCEPTION 'Solo un administrador corrige un corte' USING ERRCODE = '42501';
        END IF;
        NEW.version := OLD.version + 1;
        RETURN NEW;
      END $$`);
    await q.query('DROP TRIGGER IF EXISTS cierres_caja_congelado ON cierres_caja');
    await q.query('CREATE TRIGGER cierres_caja_congelado BEFORE UPDATE ON cierres_caja FOR EACH ROW EXECUTE FUNCTION cierres_caja_congelado()');

    // `creado_en` es el reloj, no el inicio de la transacción: dos correcciones que se esperan quedan en el orden en que se guardaron.
    await q.query(`CREATE TABLE IF NOT EXISTS ${C} (
      creado_en timestamptz NOT NULL DEFAULT clock_timestamp(), creado_por uuid NOT NULL, actualizado_en timestamptz NOT NULL DEFAULT now(), actualizado_por uuid,
      id uuid NOT NULL DEFAULT gen_random_uuid(), empresa_id uuid NOT NULL, privada_id uuid NOT NULL, cierre_id uuid NOT NULL, siguiente_id uuid,
      monto_centavos bigint NOT NULL, desglose jsonb NOT NULL, motivo text NOT NULL, antes jsonb NOT NULL, siguiente_antes jsonb, idempotency_key text NOT NULL,
      CONSTRAINT ${C}_pk PRIMARY KEY (id),
      CONSTRAINT ${C}_idempotencia_uq UNIQUE (privada_id, idempotency_key),
      CONSTRAINT ${C}_privada_fk FOREIGN KEY (empresa_id, privada_id) REFERENCES privadas (empresa_id, id),
      CONSTRAINT ${C}_cierre_fk FOREIGN KEY (privada_id, cierre_id) REFERENCES cierres_caja (privada_id, id),
      CONSTRAINT ${C}_siguiente_fk FOREIGN KEY (privada_id, siguiente_id) REFERENCES cierres_caja (privada_id, id),
      CONSTRAINT ${C}_creado_por_fk FOREIGN KEY (empresa_id, creado_por) REFERENCES usuarios (empresa_id, id),
      CONSTRAINT ${C}_monto_ck CHECK (monto_centavos <> 0 AND coalesce(suma_desglose(desglose, true) = monto_centavos, false)),
      CONSTRAINT ${C}_motivo_ck CHECK (btrim(motivo) <> '' AND char_length(motivo) <= 300),
      CONSTRAINT ${C}_antes_ck CHECK (jsonb_typeof(antes) = 'object' AND (siguiente_id IS NULL) = (siguiente_antes IS NULL)),
      CONSTRAINT ${C}_llave_ck CHECK (char_length(idempotency_key) BETWEEN 1 AND 100))`);
    await q.query(`CREATE INDEX IF NOT EXISTS ${C}_cierre ON ${C} (privada_id, cierre_id)`);
    await q.query(`GRANT SELECT, INSERT ON ${C} TO keyloop_app`);
    await q.query(`ALTER TABLE ${C} ENABLE ROW LEVEL SECURITY`);
    await q.query(`ALTER TABLE ${C} FORCE ROW LEVEL SECURITY`);
    for (const p of ['aislamiento', 'solo_administrador', 'residente_select', 'residente_insert', 'residente_update', 'residente_delete']) await q.query(`DROP POLICY IF EXISTS ${p} ON ${C}`);
    const operativa = 'empresa_id = app_empresa() AND privada_id = ANY(app_privadas())';
    await q.query(`CREATE POLICY aislamiento ON ${C} TO keyloop_app USING (${operativa}) WITH CHECK (${operativa})`);
    await q.query(`CREATE POLICY solo_administrador ON ${C} AS RESTRICTIVE FOR INSERT TO keyloop_app WITH CHECK (app_es_administrador())`);
    const nada = 'NOT app_es_residente()';
    await q.query(`CREATE POLICY residente_select ON ${C} AS RESTRICTIVE FOR SELECT TO keyloop_app USING (${nada})`);
    await q.query(`CREATE POLICY residente_insert ON ${C} AS RESTRICTIVE FOR INSERT TO keyloop_app WITH CHECK (${nada})`);
    await q.query(`CREATE POLICY residente_update ON ${C} AS RESTRICTIVE FOR UPDATE TO keyloop_app USING (${nada}) WITH CHECK (${nada})`);
    await q.query(`CREATE POLICY residente_delete ON ${C} AS RESTRICTIVE FOR DELETE TO keyloop_app USING (${nada})`);
    await q.query(`CREATE OR REPLACE FUNCTION ${C}_fija() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
      BEGIN
        RAISE EXCEPTION 'Una corrección no se cambia: se hace otra al revés' USING ERRCODE = '42501';
      END $$`);
    await q.query(`DROP TRIGGER IF EXISTS ${C}_fija ON ${C}`);
    await q.query(`CREATE TRIGGER ${C}_fija BEFORE UPDATE ON ${C} FOR EACH ROW EXECUTE FUNCTION ${C}_fija()`);
  }

  public async down(q: QueryRunner): Promise<void> {
    // Con FORCE el dueño no ve filas: se quita para comprobar, en el mismo DO (si falla, se revierte con él).
    await q.query(`DO $$ DECLARE hay boolean; BEGIN
      IF to_regclass('public.${C}') IS NOT NULL THEN
        EXECUTE 'ALTER TABLE ${C} NO FORCE ROW LEVEL SECURITY';
        EXECUTE 'SELECT EXISTS (SELECT 1 FROM ${C})' INTO hay;
        IF hay THEN
          RAISE EXCEPTION 'Hay cortes corregidos: no se revierte la migración' USING ERRCODE = '55000';
        END IF;
      END IF;
    END $$`);
    await q.query(`DROP TABLE IF EXISTS ${C}`);
    await q.query(`DROP FUNCTION IF EXISTS ${C}_fija()`);
    await q.query('DROP TRIGGER IF EXISTS cierres_caja_congelado ON cierres_caja');
    await q.query('DROP FUNCTION IF EXISTS cierres_caja_congelado()');
    await cambiarCheck(q, 'cierres_caja_saldo_a_continuar_ck', 'saldo_a_continuar_centavos = saldo_calculado_centavos + ajuste_saldo_centavos');
    await cambiarCheck(q, 'cierres_caja_desglose_saldo_ck', 'contado_desglose IS NULL OR coalesce(desglose_alcanza(contado_desglose, retiro_desglose, ajuste_desglose), false)');
    await cambiarCheck(q, 'cierres_caja_observaciones_ck', `${OBSERVACIONES}
      AND (diferencia_centavos = 0 OR observaciones IS NOT NULL OR (contado_desglose IS NOT NULL AND abs(diferencia_centavos) < 50))`);
    await q.query('ALTER TABLE cierres_caja DROP CONSTRAINT IF EXISTS cierres_caja_correccion_ck');
    await q.query('DROP FUNCTION IF EXISTS desglose_alcanza(jsonb, jsonb, jsonb, jsonb)');
    await q.query(`ALTER TABLE cierres_caja DROP COLUMN IF EXISTS version, DROP COLUMN IF EXISTS correccion_centavos, DROP COLUMN IF EXISTS correccion_desglose,
      DROP COLUMN IF EXISTS saldo_inicial_correccion_centavos`);
  }
}
