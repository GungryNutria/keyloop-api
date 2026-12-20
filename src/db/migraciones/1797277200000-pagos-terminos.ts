import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Escrita a mano e idempotente (spec 020 F2, T-2b):
 *
 * - `pagos_terminos_aceptaciones`: la evidencia de que el residente aceptó los términos y condiciones y la política de reembolsos del pago
 *   en línea (patrón de `avisos_privacidad_aceptaciones`, spec 023): cuenta, pago, versión, `sha256` del texto (de la constante
 *   `core/terminos-pago.ts`, nunca del cliente), fecha e IP. Una por pago; la inserta el Pagar en el mismo tramo que el pago (rol
 *   `pasarela`), así que no hay pago sin evidencia ni evidencia sin pago. **Append-only**: el trigger rechaza UPDATE, DELETE y TRUNCATE a
 *   cualquiera, también al dueño. Sin FK: ni a `cuentas_residente` (eliminar la cuenta no borra la prueba) ni a `pagos_en_linea` (sus
 *   pruebas revierten esa migración por separado).
 *   RLS: `aislamiento` OPERATIVA para leer (el panel, como `pagos_en_linea`); escribir, solo la pasarela. Las 4 `residente_*` RESTRICTIVE
 *   sin nada para el residente. `keyloop_app` solo tiene SELECT e INSERT.
 * - `pagos_en_linea.reembolsado_en`: cuándo salió el reembolso (lo fija `PagosDb.pasar` al pasar a `reembolsado`), para el regreso del
 *   residente. Los ya reembolsados toman su `actualizado_en` (`reembolsado` es terminal: nada lo movió después).
 *
 * `down` (solo dev; en producción el rollback es restaurar el respaldo) borra la tabla con su evidencia y la columna.
 */
const OPERATIVA = 'empresa_id = app_empresa() AND privada_id = ANY(app_privadas())';
const NADA = 'NOT app_es_residente()';
const T = 'pagos_terminos_aceptaciones';

export class PagosTerminos1797277200000 implements MigrationInterface {
  name = 'PagosTerminos1797277200000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE TABLE IF NOT EXISTS ${T} (
      id uuid NOT NULL DEFAULT gen_random_uuid(),
      empresa_id uuid NOT NULL,
      privada_id uuid NOT NULL,
      pago_id uuid NOT NULL,
      cuenta_id uuid NOT NULL,
      version text NOT NULL,
      texto_sha256 text NOT NULL,
      ip text NOT NULL,
      aceptado_en timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT ${T}_pk PRIMARY KEY (id),
      CONSTRAINT ${T}_pago_uq UNIQUE (pago_id),
      CONSTRAINT ${T}_version_ck CHECK (version ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}(-[0-9]+)?$'),
      CONSTRAINT ${T}_sha_ck CHECK (texto_sha256 ~ '^[0-9a-f]{64}$'),
      CONSTRAINT ${T}_ip_ck CHECK (ip <> ''))`);

    await q.query(
      "CREATE OR REPLACE FUNCTION pagos_terminos_inmutable() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'La aceptación de los términos del pago en línea es de solo inserción' USING ERRCODE = '42501'; END $$",
    );
    await q.query(`DROP TRIGGER IF EXISTS ${T}_inmutable ON ${T}`);
    await q.query(`CREATE TRIGGER ${T}_inmutable BEFORE UPDATE OR DELETE ON ${T} FOR EACH ROW EXECUTE FUNCTION pagos_terminos_inmutable()`);
    await q.query(`DROP TRIGGER IF EXISTS ${T}_inmutable_truncate ON ${T}`);
    await q.query(`CREATE TRIGGER ${T}_inmutable_truncate BEFORE TRUNCATE ON ${T} FOR EACH STATEMENT EXECUTE FUNCTION pagos_terminos_inmutable()`);

    await q.query(`ALTER TABLE ${T} ENABLE ROW LEVEL SECURITY`);
    await q.query(`ALTER TABLE ${T} FORCE ROW LEVEL SECURITY`);
    await q.query(`DROP POLICY IF EXISTS aislamiento ON ${T}`);
    await q.query(`CREATE POLICY aislamiento ON ${T} TO keyloop_app USING (${OPERATIVA}) WITH CHECK (${OPERATIVA} AND app_es_pasarela())`);
    for (const p of ['select', 'insert', 'update', 'delete']) await q.query(`DROP POLICY IF EXISTS residente_${p} ON ${T}`);
    await q.query(`CREATE POLICY residente_select ON ${T} AS RESTRICTIVE FOR SELECT TO keyloop_app USING (${NADA})`);
    await q.query(`CREATE POLICY residente_insert ON ${T} AS RESTRICTIVE FOR INSERT TO keyloop_app WITH CHECK (${NADA})`);
    await q.query(`CREATE POLICY residente_update ON ${T} AS RESTRICTIVE FOR UPDATE TO keyloop_app USING (${NADA}) WITH CHECK (${NADA})`);
    await q.query(`CREATE POLICY residente_delete ON ${T} AS RESTRICTIVE FOR DELETE TO keyloop_app USING (${NADA})`);
    await q.query(`GRANT SELECT, INSERT ON ${T} TO keyloop_app`);

    await q.query('ALTER TABLE pagos_en_linea ADD COLUMN IF NOT EXISTS reembolsado_en timestamptz');
    // Con FORCE el dueño no ve filas: se quita solo para el relleno, en el mismo DO (si falla, se revierte con él).
    await q.query(`DO $$ BEGIN
      EXECUTE 'ALTER TABLE pagos_en_linea NO FORCE ROW LEVEL SECURITY';
      UPDATE pagos_en_linea SET reembolsado_en = actualizado_en WHERE estado = 'reembolsado' AND reembolsado_en IS NULL;
      EXECUTE 'ALTER TABLE pagos_en_linea FORCE ROW LEVEL SECURITY';
    END $$`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query('ALTER TABLE pagos_en_linea DROP COLUMN IF EXISTS reembolsado_en');
    // Las políticas, CHECKs, triggers y GRANT se van con la tabla.
    await q.query(`DROP TABLE IF EXISTS ${T}`);
    await q.query('DROP FUNCTION IF EXISTS pagos_terminos_inmutable()');
  }
}
