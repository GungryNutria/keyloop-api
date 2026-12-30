import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Corte de caja por billetes y monedas (spec 053: R-1 a R-4, R-8). Escrita a mano. No destructiva: agrega columnas y no toca filas.
 * - `cierres_caja`: `contado_desglose`, `retiro_desglose` y `ajuste_desglose` (jsonb `{"<denominación en centavos>": piezas}`, sin ceros) y
 *   `retiro_recibe`. `contado_desglose` NULL = cierre sin desglose: conserva su fórmula y sus cifras (AC-6).
 * - `solicitudes.ajuste_desglose`: el ajuste por denominación que pidió un supervisor, para aplicarlo tal cual al autorizarlo.
 * - `suma_desglose(jsonb, con_signo)`: el total en centavos, o NULL si el desglose no es válido (denominación fuera del catálogo o piezas que
 *   no son enteras). `desglose_alcanza(contado, retiro, ajuste)`: ninguna denominación retira más de lo contado ni queda en negativo.
 *   Un CHECK que da NULL pasa: por eso toda comparación va con COALESCE(…, false).
 * - `cierres_caja_saldo_calculado_ck`: contado − retiro con desglose (D5); esperado − retiro sin él. Vuelve a validar las filas que ya existen.
 * - `cierres_caja_observaciones_ck`: con desglose, una diferencia de menos de 50 centavos no pide observaciones (D8); sin él, como antes.
 * GRANT y RLS son los de cada tabla y cubren las columnas nuevas; las funciones son puras y no leen tablas.
 * `down` es simétrico: falla si ya hay cierres o solicitudes con desglose (borrarlo perdería el conteo y rompería la fórmula anterior).
 */
export class CorteDenominacion1797280500000 implements MigrationInterface {
  name = 'CorteDenominacion1797280500000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE FUNCTION suma_desglose(d jsonb, con_signo boolean) RETURNS bigint LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog AS $$
      DECLARE
        total bigint := 0;
        k text;
        v jsonb;
      BEGIN
        IF d IS NULL OR jsonb_typeof(d) <> 'object' THEN RETURN NULL; END IF;
        FOR k, v IN SELECT key, value FROM jsonb_each(d) LOOP
          IF k NOT IN (${LLAVES}) OR v::text !~ (CASE WHEN con_signo THEN '^-?[0-9]{1,5}$' ELSE '^[0-9]{1,5}$' END) THEN RETURN NULL; END IF;
          total := total + k::bigint * (v::text)::bigint;
        END LOOP;
        RETURN total;
      END $$`);
    await q.query(`CREATE FUNCTION desglose_alcanza(contado jsonb, retiro jsonb, ajuste jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
      SELECT bool_and(c >= r AND c - r + a >= 0) FROM (
        SELECT coalesce((contado ->> k)::numeric, 0) AS c, coalesce((retiro ->> k)::numeric, 0) AS r, coalesce((ajuste ->> k)::numeric, 0) AS a
        FROM unnest(ARRAY[${LLAVES}]) AS k) x $$`);

    await q.query('ALTER TABLE cierres_caja ADD COLUMN contado_desglose jsonb, ADD COLUMN retiro_desglose jsonb, ADD COLUMN retiro_recibe text, ADD COLUMN ajuste_desglose jsonb');
    await q.query('ALTER TABLE cierres_caja DROP CONSTRAINT cierres_caja_saldo_calculado_ck');
    await q.query(`ALTER TABLE cierres_caja ADD CONSTRAINT cierres_caja_saldo_calculado_ck CHECK (
      saldo_calculado_centavos = CASE WHEN contado_desglose IS NULL THEN esperado_centavos ELSE contado_centavos END - retiro_banco_centavos)`);
    await q.query('ALTER TABLE cierres_caja DROP CONSTRAINT cierres_caja_observaciones_ck');
    await q.query(`ALTER TABLE cierres_caja ADD CONSTRAINT cierres_caja_observaciones_ck CHECK (${OBSERVACIONES}
      AND (diferencia_centavos = 0 OR observaciones IS NOT NULL OR (contado_desglose IS NOT NULL AND abs(diferencia_centavos) < 50)))`);
    await q.query(`ALTER TABLE cierres_caja ADD CONSTRAINT cierres_caja_desglose_ck CHECK (
      CASE WHEN contado_desglose IS NULL THEN num_nonnulls(retiro_desglose, retiro_recibe, ajuste_desglose) = 0
      ELSE coalesce(suma_desglose(contado_desglose, false) = contado_centavos, false)
        AND CASE WHEN retiro_banco_centavos = 0 THEN num_nonnulls(retiro_desglose, retiro_recibe) = 0
          ELSE coalesce(suma_desglose(retiro_desglose, false) = retiro_banco_centavos, false)
            AND coalesce(btrim(retiro_recibe) <> '' AND char_length(retiro_recibe) <= 80, false) END
        AND CASE WHEN ajuste_desglose IS NULL THEN ajuste_saldo_centavos = 0
          ELSE coalesce(suma_desglose(ajuste_desglose, true) = ajuste_saldo_centavos, false) END
      END)`);
    // Postgres evalúa los CHECK por nombre: este va después de `…_desglose_ck`, que ya rechazó un desglose con forma inválida.
    await q.query(`ALTER TABLE cierres_caja ADD CONSTRAINT cierres_caja_desglose_saldo_ck CHECK (
      contado_desglose IS NULL OR coalesce(desglose_alcanza(contado_desglose, retiro_desglose, ajuste_desglose), false))`);

    await q.query('ALTER TABLE solicitudes ADD COLUMN ajuste_desglose jsonb');
    await q.query(`ALTER TABLE solicitudes ADD CONSTRAINT solicitudes_ajuste_desglose_ck CHECK (
      ajuste_desglose IS NULL OR (tipo = 'cierre_ajuste' AND coalesce(suma_desglose(ajuste_desglose, true) = monto_centavos, false)))`);
  }

  public async down(q: QueryRunner): Promise<void> {
    // Con FORCE el dueño no ve filas (no tiene política): sin quitarlo, la comprobación pasaría siempre.
    for (const t of ['cierres_caja', 'solicitudes']) await q.query(`ALTER TABLE ${t} NO FORCE ROW LEVEL SECURITY`);
    await q.query(`DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM cierres_caja WHERE contado_desglose IS NOT NULL) OR EXISTS (SELECT 1 FROM solicitudes WHERE ajuste_desglose IS NOT NULL) THEN
        RAISE EXCEPTION 'Hay cortes contados por denominación: no se revierte la migración' USING ERRCODE = '55000';
      END IF; END $$`);
    for (const t of ['cierres_caja', 'solicitudes']) await q.query(`ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`);
    await q.query('ALTER TABLE solicitudes DROP CONSTRAINT solicitudes_ajuste_desglose_ck');
    await q.query('ALTER TABLE solicitudes DROP COLUMN ajuste_desglose');
    await q.query('ALTER TABLE cierres_caja DROP CONSTRAINT cierres_caja_desglose_saldo_ck');
    await q.query('ALTER TABLE cierres_caja DROP CONSTRAINT cierres_caja_desglose_ck');
    await q.query('ALTER TABLE cierres_caja DROP CONSTRAINT cierres_caja_saldo_calculado_ck');
    await q.query('ALTER TABLE cierres_caja ADD CONSTRAINT cierres_caja_saldo_calculado_ck CHECK (saldo_calculado_centavos = esperado_centavos - retiro_banco_centavos)');
    await q.query('ALTER TABLE cierres_caja DROP CONSTRAINT cierres_caja_observaciones_ck');
    await q.query(`ALTER TABLE cierres_caja ADD CONSTRAINT cierres_caja_observaciones_ck CHECK (${OBSERVACIONES} AND (diferencia_centavos = 0 OR observaciones IS NOT NULL))`);
    await q.query('ALTER TABLE cierres_caja DROP COLUMN contado_desglose, DROP COLUMN retiro_desglose, DROP COLUMN retiro_recibe, DROP COLUMN ajuste_desglose');
    await q.query('DROP FUNCTION desglose_alcanza(jsonb, jsonb, jsonb)');
    await q.query('DROP FUNCTION suma_desglose(jsonb, boolean)');
  }
}

const OBSERVACIONES = "(observaciones IS NULL OR (btrim(observaciones) <> '' AND char_length(observaciones) <= 300))";

/** Fijo aquí y no importado de `core/denominaciones.ts`: una migración aplicada no cambia. */
const LLAVES = [100000, 50000, 20000, 10000, 5000, 2000, 1000, 500, 200, 100, 50].map((x) => `'${x}'`).join(', ');
