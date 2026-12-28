import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Firma del aviso de privacidad y de los reglamentos (spec 045, G3a y G3b). Los textos viven en el código (`src/legal`), no en la base.
 * - `privadas`: los cuatro datos que el texto toma de cada una; nulos hasta capturarlos. `copiar_configuracion` no los copia.
 * - `firmas_impresiones`: qué texto se imprimió para firmar en papel, con los datos que llevaba (los de la privada y los de la persona). De solo inserción.
 * - `firmas_titular`: la evidencia de cada firma, de solo inserción (trigger, también para el dueño). Siempre lleva lo impreso; en pantalla, el trazo, y en
 *   papel, la impresión. Una por titular, documento y versión; en papel, una foto que salió mal se corrige con otra que dice a cuál reemplaza.
 * - `documentos_titular` recibe los firmados (`origen = 'firma'`), que no cuentan para «uno activo por clase»: una versión nueva no quita la anterior.
 * `down` falla con 55000 si ya se imprimió o se firmó algo.
 */
const SUBIDOS = "'ine', 'comprobante_domicilio', 'contrato_arrendamiento'";
const FIRMADOS = "'aviso_privacidad', 'reglamento'";
const DATOS = ['fraccionamiento_nombre', 'caseta_residentes', 'caseta_visitas', 'asociacion_colonos'];
const TABLAS = ['firmas_impresiones', 'firmas_titular'];

export class Firmas1797279700000 implements MigrationInterface {
  name = 'Firmas1797279700000';

  public async up(q: QueryRunner): Promise<void> {
    for (const c of DATOS) await q.query(`ALTER TABLE privadas ADD COLUMN IF NOT EXISTS ${c} text NULL`);
    await q.query('ALTER TABLE privadas DROP CONSTRAINT IF EXISTS privadas_datos_firma_ck');
    await q.query(`ALTER TABLE privadas ADD CONSTRAINT privadas_datos_firma_ck CHECK (${DATOS.map((c) => `(${c} IS NULL OR length(btrim(${c})) BETWEEN 1 AND 120)`).join(' AND ')})`);

    for (const c of ['documentos_titular_clase_ck', 'documentos_titular_origen_ck']) await q.query(`ALTER TABLE documentos_titular DROP CONSTRAINT IF EXISTS ${c}`);
    await q.query(`ALTER TABLE documentos_titular ADD CONSTRAINT documentos_titular_clase_ck CHECK ((origen = 'firma' AND clase IN (${FIRMADOS})) OR (origen <> 'firma' AND clase IN (${SUBIDOS})))`);
    await q.query(`ALTER TABLE documentos_titular ADD CONSTRAINT documentos_titular_origen_ck CHECK (
      (origen = 'pdf' AND paginas IS NULL) OR (origen = 'fotos' AND paginas IS NOT NULL AND paginas BETWEEN 1 AND 20) OR (origen = 'firma' AND (paginas IS NULL OR paginas > 0)))`);
    // Lo firmado se conserva: solo se borra el archivo suelto de una firma que no se completó.
    await q.query('ALTER TABLE documentos_titular DROP CONSTRAINT IF EXISTS documentos_titular_firma_conserva_ck');
    await q.query("ALTER TABLE documentos_titular ADD CONSTRAINT documentos_titular_firma_conserva_ck CHECK (origen <> 'firma' OR objeto_borrado_en IS NULL OR estado = 'fallido')");
    // La usa una llave foránea de `firmas_titular`: al repetir `up` no se quita ni se pone otra vez.
    await q.query("DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'documentos_titular_privada_uq') THEN ALTER TABLE documentos_titular ADD CONSTRAINT documentos_titular_privada_uq UNIQUE (privada_id, id); END IF; END $$");
    await q.query('DROP INDEX IF EXISTS documentos_titular_activo_uq');
    await q.query("CREATE UNIQUE INDEX documentos_titular_activo_uq ON documentos_titular (titular_id, clase) WHERE estado = 'activo' AND origen <> 'firma'");

    // Lo que tienen en común: de quién y qué texto, ya con los datos de la privada.
    const comunes = `creado_en timestamptz NOT NULL DEFAULT now(), creado_por uuid NOT NULL, actualizado_en timestamptz NOT NULL DEFAULT now(), actualizado_por uuid,
      id uuid NOT NULL DEFAULT gen_random_uuid(), empresa_id uuid NOT NULL, privada_id uuid NOT NULL, titular_id uuid NOT NULL,
      clase text NOT NULL, tipo_persona text NOT NULL, version text NOT NULL, huella_original text NOT NULL, huella_texto text NOT NULL, datos_privada jsonb NOT NULL`;
    const candados = (t: string) => `CONSTRAINT ${t}_pk PRIMARY KEY (id),
      CONSTRAINT ${t}_privada_fk FOREIGN KEY (empresa_id, privada_id) REFERENCES privadas (empresa_id, id),
      CONSTRAINT ${t}_titular_fk FOREIGN KEY (privada_id, titular_id) REFERENCES titulares (privada_id, id),
      CONSTRAINT ${t}_creado_fk FOREIGN KEY (empresa_id, creado_por) REFERENCES usuarios (empresa_id, id),
      CONSTRAINT ${t}_clase_ck CHECK (clase IN (${FIRMADOS}) AND tipo_persona IN ('residente', 'proveedor', 'escolar'))`;
    await q.query(`CREATE TABLE IF NOT EXISTS firmas_impresiones (${comunes}, impreso jsonb NOT NULL, ${candados('firmas_impresiones')})`);
    await q.query('CREATE INDEX IF NOT EXISTS firmas_impresiones_titular ON firmas_impresiones (titular_id, creado_en)');
    await q.query(`CREATE TABLE IF NOT EXISTS firmas_titular (${comunes},
      documento_id uuid NOT NULL, medio text NOT NULL, atendio_por uuid NOT NULL, firmado_en timestamptz NOT NULL, huella_firmado text NOT NULL,
      trazo jsonb, impreso jsonb, impresion_id uuid, reemplaza_a uuid,
      ${candados('firmas_titular')},
      CONSTRAINT firmas_titular_documento_uq UNIQUE (documento_id),
      CONSTRAINT firmas_titular_reemplaza_uq UNIQUE (reemplaza_a),
      CONSTRAINT firmas_titular_documento_fk FOREIGN KEY (privada_id, documento_id) REFERENCES documentos_titular (privada_id, id),
      CONSTRAINT firmas_titular_atendio_fk FOREIGN KEY (empresa_id, atendio_por) REFERENCES usuarios (empresa_id, id),
      CONSTRAINT firmas_titular_impresion_fk FOREIGN KEY (impresion_id) REFERENCES firmas_impresiones (id),
      CONSTRAINT firmas_titular_reemplaza_fk FOREIGN KEY (reemplaza_a) REFERENCES firmas_titular (id),
      CONSTRAINT firmas_titular_medio_ck CHECK (
        (medio IN ('caja', 'celular') AND trazo IS NOT NULL AND impreso IS NOT NULL AND impresion_id IS NULL AND reemplaza_a IS NULL)
        OR (medio = 'papel' AND trazo IS NULL AND impreso IS NOT NULL AND impresion_id IS NOT NULL)))`);
    await q.query(`CREATE UNIQUE INDEX IF NOT EXISTS firmas_titular_una_uq ON firmas_titular (titular_id, clase, (CASE WHEN clase = 'reglamento' THEN tipo_persona ELSE '' END), version) WHERE reemplaza_a IS NULL`);

    await q.query("CREATE OR REPLACE FUNCTION firmas_inmutables() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'La evidencia de una firma es de solo inserción' USING ERRCODE = '42501'; END $$");
    await q.query('GRANT SELECT, INSERT ON firmas_impresiones, firmas_titular TO keyloop_app');
    for (const t of TABLAS) {
      await q.query(`DROP TRIGGER IF EXISTS ${t}_fija ON ${t}`);
      await q.query(`CREATE TRIGGER ${t}_fija BEFORE UPDATE OR DELETE ON ${t} FOR EACH ROW EXECUTE FUNCTION firmas_inmutables()`);
      await q.query(`DROP TRIGGER IF EXISTS ${t}_fija_truncate ON ${t}`);
      await q.query(`CREATE TRIGGER ${t}_fija_truncate BEFORE TRUNCATE ON ${t} FOR EACH STATEMENT EXECUTE FUNCTION firmas_inmutables()`);
      await q.query(`ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY`);
      await q.query(`ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`);
      for (const p of ['aislamiento', 'residente_select', 'residente_insert', 'residente_update', 'residente_delete']) await q.query(`DROP POLICY IF EXISTS ${p} ON ${t}`);
      const operativa = 'empresa_id = app_empresa() AND privada_id = ANY(app_privadas())';
      await q.query(`CREATE POLICY aislamiento ON ${t} TO keyloop_app USING (${operativa}) WITH CHECK (${operativa})`);
      const nada = 'NOT app_es_residente()';
      await q.query(`CREATE POLICY residente_select ON ${t} AS RESTRICTIVE FOR SELECT TO keyloop_app USING (${nada})`);
      await q.query(`CREATE POLICY residente_insert ON ${t} AS RESTRICTIVE FOR INSERT TO keyloop_app WITH CHECK (${nada})`);
      await q.query(`CREATE POLICY residente_update ON ${t} AS RESTRICTIVE FOR UPDATE TO keyloop_app USING (${nada}) WITH CHECK (${nada})`);
      await q.query(`CREATE POLICY residente_delete ON ${t} AS RESTRICTIVE FOR DELETE TO keyloop_app USING (${nada})`);
    }
  }

  public async down(q: QueryRunner): Promise<void> {
    // Con FORCE el dueño no ve filas: se quita para comprobar, en el mismo DO (si falla, se revierte con él).
    await q.query(`DO $$ DECLARE hay boolean; BEGIN
      IF to_regclass('public.firmas_impresiones') IS NOT NULL THEN
        EXECUTE 'ALTER TABLE firmas_impresiones NO FORCE ROW LEVEL SECURITY';
        EXECUTE 'ALTER TABLE documentos_titular NO FORCE ROW LEVEL SECURITY';
        EXECUTE 'SELECT EXISTS (SELECT 1 FROM firmas_impresiones) OR EXISTS (SELECT 1 FROM documentos_titular WHERE origen = ''firma'')' INTO hay;
        IF hay THEN
          RAISE EXCEPTION 'Hay firmas o impresiones para firmar: no se revierte la migración' USING ERRCODE = '55000';
        END IF;
        EXECUTE 'ALTER TABLE documentos_titular FORCE ROW LEVEL SECURITY';
      END IF;
    END $$`);
    for (const t of ['firmas_titular', 'firmas_impresiones']) await q.query(`DROP TABLE IF EXISTS ${t}`);
    await q.query('DROP FUNCTION IF EXISTS firmas_inmutables()');
    await q.query('DROP INDEX IF EXISTS documentos_titular_activo_uq');
    await q.query("CREATE UNIQUE INDEX documentos_titular_activo_uq ON documentos_titular (titular_id, clase) WHERE estado = 'activo'");
    for (const c of ['documentos_titular_firma_conserva_ck', 'documentos_titular_clase_ck', 'documentos_titular_origen_ck', 'documentos_titular_privada_uq']) await q.query(`ALTER TABLE documentos_titular DROP CONSTRAINT IF EXISTS ${c}`);
    await q.query(`ALTER TABLE documentos_titular ADD CONSTRAINT documentos_titular_clase_ck CHECK (clase IN (${SUBIDOS}))`);
    await q.query("ALTER TABLE documentos_titular ADD CONSTRAINT documentos_titular_origen_ck CHECK ((origen = 'pdf' AND paginas IS NULL) OR (origen = 'fotos' AND paginas BETWEEN 1 AND 20))");
    await q.query('ALTER TABLE privadas DROP CONSTRAINT IF EXISTS privadas_datos_firma_ck');
    for (const c of DATOS) await q.query(`ALTER TABLE privadas DROP COLUMN IF EXISTS ${c}`);
  }
}
