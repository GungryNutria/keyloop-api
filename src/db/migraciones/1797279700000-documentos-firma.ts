import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Documentos para firmar y firmas (spec 045, G3a y G3b).
 * - `documentos_firma`, de la empresa: el PDF del aviso o del reglamento de cada tipo de persona, sus recuadros y su versión. `pendiente` → `borrador` o
 *   `fallida`; `borrador` → `vigente` o `descartada`; `vigente` → `retirada`. Una vigente y un borrador por documento. Ya publicada no cambia (trigger,
 *   también para el dueño): solo pasa a retirada.
 * - `firmas_impresiones`: qué versión se imprimió para firmar en papel, quién y cuándo. De solo inserción.
 * - `firmas_titular`: la evidencia de cada firma, de solo inserción (trigger). En pantalla lleva el trazo y lo impreso; en papel, no. Una por titular y
 *   versión; una firma en papel mal fotografiada se corrige con otra que dice a cuál reemplaza.
 * - `documentos_titular` recibe los firmados (`origen = 'firma'`), que no cuentan para «uno activo por clase»: una versión nueva no quita la anterior.
 * `down` falla con 55000 si ya se publicó, se imprimió o se firmó algo.
 */
const CLASES = "'ine', 'comprobante_domicilio', 'contrato_arrendamiento'";
const FIRMAS = "'aviso_privacidad', 'reglamento'";
const GRUPO = "empresa_id, clase, coalesce(tipo_persona, '')";
const TABLAS = ['documentos_firma', 'firmas_impresiones', 'firmas_titular'];

export class DocumentosFirma1797279700000 implements MigrationInterface {
  name = 'DocumentosFirma1797279700000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE TABLE IF NOT EXISTS documentos_firma (
      creado_en timestamptz NOT NULL DEFAULT now(), creado_por uuid NOT NULL, actualizado_en timestamptz NOT NULL DEFAULT now(), actualizado_por uuid,
      id uuid NOT NULL DEFAULT gen_random_uuid(), empresa_id uuid NOT NULL,
      clase text NOT NULL, tipo_persona text, version_aviso text, estado text NOT NULL, version int, clave text NOT NULL, huella text NOT NULL, bytes bigint NOT NULL, paginas int NOT NULL,
      hojas jsonb NOT NULL, campos jsonb NOT NULL DEFAULT '[]', exige_firmar_otra_vez boolean NOT NULL DEFAULT false,
      publicada_en timestamptz, publicada_por uuid, retirada_en timestamptz, retirada_por uuid, objeto_borrado_en timestamptz,
      CONSTRAINT documentos_firma_pk PRIMARY KEY (id),
      CONSTRAINT documentos_firma_empresa_uq UNIQUE (empresa_id, id),
      CONSTRAINT documentos_firma_clave_uq UNIQUE (clave),
      CONSTRAINT documentos_firma_empresa_fk FOREIGN KEY (empresa_id) REFERENCES empresas (id),
      CONSTRAINT documentos_firma_creado_fk FOREIGN KEY (empresa_id, creado_por) REFERENCES usuarios (empresa_id, id),
      CONSTRAINT documentos_firma_publicada_fk FOREIGN KEY (empresa_id, publicada_por) REFERENCES usuarios (empresa_id, id),
      CONSTRAINT documentos_firma_retirada_fk FOREIGN KEY (empresa_id, retirada_por) REFERENCES usuarios (empresa_id, id),
      CONSTRAINT documentos_firma_clase_ck CHECK (
        (clase = 'aviso_privacidad' AND tipo_persona IS NULL AND version_aviso IS NOT NULL)
        OR (clase = 'reglamento' AND tipo_persona IS NOT NULL AND tipo_persona IN ('residente', 'proveedor', 'escolar') AND version_aviso IS NULL)),
      CONSTRAINT documentos_firma_paginas_ck CHECK (paginas BETWEEN 1 AND 30 AND bytes > 0),
      CONSTRAINT documentos_firma_estado_ck CHECK (
        (estado IN ('pendiente', 'fallida', 'borrador', 'descartada') AND version IS NULL AND publicada_en IS NULL AND retirada_en IS NULL)
        OR (estado = 'vigente' AND version > 0 AND publicada_en IS NOT NULL AND publicada_por IS NOT NULL AND retirada_en IS NULL)
        OR (estado = 'retirada' AND version > 0 AND publicada_en IS NOT NULL AND retirada_en IS NOT NULL AND retirada_por IS NOT NULL)))`);
    for (const estado of ['vigente', 'borrador']) await q.query(`CREATE UNIQUE INDEX IF NOT EXISTS documentos_firma_${estado}_uq ON documentos_firma (${GRUPO}) WHERE estado = '${estado}'`);
    await q.query(`CREATE UNIQUE INDEX IF NOT EXISTS documentos_firma_version_uq ON documentos_firma (${GRUPO}, version) WHERE version IS NOT NULL`);

    // Los firmados son documentos del titular.
    for (const c of ['documentos_titular_clase_ck', 'documentos_titular_origen_ck']) await q.query(`ALTER TABLE documentos_titular DROP CONSTRAINT IF EXISTS ${c}`);
    await q.query(`ALTER TABLE documentos_titular ADD CONSTRAINT documentos_titular_clase_ck CHECK ((origen = 'firma' AND clase IN (${FIRMAS})) OR (origen <> 'firma' AND clase IN (${CLASES})))`);
    await q.query(`ALTER TABLE documentos_titular ADD CONSTRAINT documentos_titular_origen_ck CHECK (
      (origen = 'pdf' AND paginas IS NULL) OR (origen = 'fotos' AND paginas IS NOT NULL AND paginas BETWEEN 1 AND 20) OR (origen = 'firma' AND (paginas IS NULL OR paginas BETWEEN 1 AND 30)))`);
    // La usa una llave foránea de `firmas_titular`: al repetir `up` no se quita ni se pone otra vez.
    await q.query("DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'documentos_titular_privada_uq') THEN ALTER TABLE documentos_titular ADD CONSTRAINT documentos_titular_privada_uq UNIQUE (privada_id, id); END IF; END $$");
    await q.query('DROP INDEX IF EXISTS documentos_titular_activo_uq');
    await q.query("CREATE UNIQUE INDEX documentos_titular_activo_uq ON documentos_titular (titular_id, clase) WHERE estado = 'activo' AND origen <> 'firma'");

    const operativa = `creado_en timestamptz NOT NULL DEFAULT now(), creado_por uuid NOT NULL, actualizado_en timestamptz NOT NULL DEFAULT now(), actualizado_por uuid,
      id uuid NOT NULL DEFAULT gen_random_uuid(), empresa_id uuid NOT NULL, privada_id uuid NOT NULL, titular_id uuid NOT NULL, documento_firma_id uuid NOT NULL`;
    const llaves = (t: string) => `CONSTRAINT ${t}_pk PRIMARY KEY (id),
      CONSTRAINT ${t}_privada_fk FOREIGN KEY (empresa_id, privada_id) REFERENCES privadas (empresa_id, id),
      CONSTRAINT ${t}_titular_fk FOREIGN KEY (privada_id, titular_id) REFERENCES titulares (privada_id, id),
      CONSTRAINT ${t}_documento_firma_fk FOREIGN KEY (empresa_id, documento_firma_id) REFERENCES documentos_firma (empresa_id, id),
      CONSTRAINT ${t}_creado_fk FOREIGN KEY (empresa_id, creado_por) REFERENCES usuarios (empresa_id, id)`;
    await q.query(`CREATE TABLE IF NOT EXISTS firmas_impresiones (${operativa}, ${llaves('firmas_impresiones')})`);
    await q.query('CREATE INDEX IF NOT EXISTS firmas_impresiones_titular ON firmas_impresiones (titular_id, creado_en)');
    await q.query(`CREATE TABLE IF NOT EXISTS firmas_titular (${operativa},
      documento_id uuid NOT NULL, clase text NOT NULL, tipo_persona text NOT NULL, version int NOT NULL, medio text NOT NULL, atendio_por uuid NOT NULL, firmado_en timestamptz NOT NULL,
      huella_original text NOT NULL, huella_firmado text NOT NULL, trazo jsonb, impreso jsonb, paginas_mostradas int, impresion_id uuid, reemplaza_a uuid,
      ${llaves('firmas_titular')},
      CONSTRAINT firmas_titular_documento_uq UNIQUE (documento_id),
      CONSTRAINT firmas_titular_reemplaza_uq UNIQUE (reemplaza_a),
      CONSTRAINT firmas_titular_documento_fk FOREIGN KEY (privada_id, documento_id) REFERENCES documentos_titular (privada_id, id),
      CONSTRAINT firmas_titular_atendio_fk FOREIGN KEY (empresa_id, atendio_por) REFERENCES usuarios (empresa_id, id),
      CONSTRAINT firmas_titular_impresion_fk FOREIGN KEY (impresion_id) REFERENCES firmas_impresiones (id),
      CONSTRAINT firmas_titular_reemplaza_fk FOREIGN KEY (reemplaza_a) REFERENCES firmas_titular (id),
      CONSTRAINT firmas_titular_medio_ck CHECK (
        (medio IN ('caja', 'celular') AND trazo IS NOT NULL AND impreso IS NOT NULL AND paginas_mostradas > 0 AND impresion_id IS NULL AND reemplaza_a IS NULL)
        OR (medio = 'papel' AND trazo IS NULL AND impreso IS NULL AND paginas_mostradas IS NULL AND impresion_id IS NOT NULL)))`);
    await q.query('CREATE UNIQUE INDEX IF NOT EXISTS firmas_titular_una_uq ON firmas_titular (titular_id, documento_firma_id) WHERE reemplaza_a IS NULL');
    await q.query('CREATE INDEX IF NOT EXISTS firmas_titular_version ON firmas_titular (documento_firma_id)');

    await q.query(`CREATE OR REPLACE FUNCTION documentos_firma_publicada() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE cambia text[] := ARRAY['estado', 'retirada_en', 'retirada_por', 'actualizado_en', 'actualizado_por'];
      BEGIN
        IF TG_OP = 'TRUNCATE' THEN RAISE EXCEPTION 'Los documentos para firmar no se borran' USING ERRCODE = '42501'; END IF;
        IF OLD.version IS NOT NULL AND NOT (TG_OP = 'UPDATE' AND OLD.estado = 'vigente' AND to_jsonb(NEW) ->> 'estado' = 'retirada' AND to_jsonb(NEW) - cambia = to_jsonb(OLD) - cambia) THEN
          RAISE EXCEPTION 'Una versión publicada no cambia' USING ERRCODE = '42501';
        END IF;
        IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
        RETURN NEW;
      END $$`);
    await q.query("CREATE OR REPLACE FUNCTION firmas_inmutables() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'La evidencia de una firma es de solo inserción' USING ERRCODE = '42501'; END $$");
    for (const [t, f] of [['documentos_firma', 'documentos_firma_publicada'], ['firmas_impresiones', 'firmas_inmutables'], ['firmas_titular', 'firmas_inmutables']]) {
      await q.query(`DROP TRIGGER IF EXISTS ${t}_fija ON ${t}`);
      await q.query(`CREATE TRIGGER ${t}_fija BEFORE UPDATE OR DELETE ON ${t} FOR EACH ROW EXECUTE FUNCTION ${f}()`);
      await q.query(`DROP TRIGGER IF EXISTS ${t}_fija_truncate ON ${t}`);
      await q.query(`CREATE TRIGGER ${t}_fija_truncate BEFORE TRUNCATE ON ${t} FOR EACH STATEMENT EXECUTE FUNCTION ${f}()`);
    }

    // RLS: los documentos son de la empresa; impresiones y firmas, de la privada. El residente no los ve ni los escribe.
    await q.query('GRANT SELECT, INSERT, UPDATE ON documentos_firma TO keyloop_app');
    await q.query('GRANT SELECT, INSERT ON firmas_impresiones, firmas_titular TO keyloop_app');
    for (const t of TABLAS) {
      await q.query(`ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY`);
      await q.query(`ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`);
      for (const p of ['aislamiento', 'residente_select', 'residente_insert', 'residente_update', 'residente_delete']) await q.query(`DROP POLICY IF EXISTS ${p} ON ${t}`);
      const suya = t === 'documentos_firma' ? 'empresa_id = app_empresa()' : 'empresa_id = app_empresa() AND privada_id = ANY(app_privadas())';
      await q.query(`CREATE POLICY aislamiento ON ${t} TO keyloop_app USING (${suya}) WITH CHECK (${suya})`);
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
      IF to_regclass('public.documentos_firma') IS NOT NULL THEN
        EXECUTE 'ALTER TABLE documentos_firma NO FORCE ROW LEVEL SECURITY';
        EXECUTE 'ALTER TABLE documentos_titular NO FORCE ROW LEVEL SECURITY';
        EXECUTE 'SELECT EXISTS (SELECT 1 FROM documentos_firma WHERE version IS NOT NULL) OR EXISTS (SELECT 1 FROM documentos_titular WHERE origen = ''firma'')' INTO hay;
        IF hay THEN
          RAISE EXCEPTION 'Hay documentos para firmar publicados o firmas: no se revierte la migración' USING ERRCODE = '55000';
        END IF;
        EXECUTE 'ALTER TABLE documentos_titular FORCE ROW LEVEL SECURITY';
      END IF;
    END $$`);
    for (const t of ['firmas_titular', 'firmas_impresiones', 'documentos_firma']) await q.query(`DROP TABLE IF EXISTS ${t}`);
    await q.query('DROP FUNCTION IF EXISTS documentos_firma_publicada()');
    await q.query('DROP FUNCTION IF EXISTS firmas_inmutables()');
    await q.query('DROP INDEX IF EXISTS documentos_titular_activo_uq');
    await q.query("CREATE UNIQUE INDEX documentos_titular_activo_uq ON documentos_titular (titular_id, clase) WHERE estado = 'activo'");
    for (const c of ['documentos_titular_clase_ck', 'documentos_titular_origen_ck', 'documentos_titular_privada_uq']) await q.query(`ALTER TABLE documentos_titular DROP CONSTRAINT IF EXISTS ${c}`);
    await q.query(`ALTER TABLE documentos_titular ADD CONSTRAINT documentos_titular_clase_ck CHECK (clase IN (${CLASES}))`);
    await q.query("ALTER TABLE documentos_titular ADD CONSTRAINT documentos_titular_origen_ck CHECK ((origen = 'pdf' AND paginas IS NULL) OR (origen = 'fotos' AND paginas BETWEEN 1 AND 20))");
  }
}
