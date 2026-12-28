import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Documentos del titular (spec 045). Tabla nueva `documentos_titular`: la ficha de cada archivo; el archivo vive en el almacén, en `clave`.
 * - `pendiente` (subiendo) → `activo` o `fallido`; `activo` → `reemplazado` o `eliminado`. A lo más uno activo por titular y clase.
 * - No guarda el nombre del archivo. `huella`: SHA-256 de lo recibido, para reconocer un reintento.
 * - `objeto_borrado_en`: el objeto ya no está en el almacén; con él nulo, una fila que no es `activo` dice qué falta limpiar.
 * - Sin DELETE: la fila es la constancia. RLS como `devoluciones_ticket`: el residente no la ve ni la escribe.
 * `down` falla con 55000 si ya hay documentos: se perdería dónde está cada archivo.
 */
export class DocumentosTitular1797279600000 implements MigrationInterface {
  name = 'DocumentosTitular1797279600000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE TABLE IF NOT EXISTS documentos_titular (
      creado_en timestamptz NOT NULL DEFAULT now(), creado_por uuid NOT NULL, actualizado_en timestamptz NOT NULL DEFAULT now(), actualizado_por uuid,
      id uuid NOT NULL DEFAULT gen_random_uuid(), empresa_id uuid NOT NULL, privada_id uuid NOT NULL,
      titular_id uuid NOT NULL, clase text NOT NULL, estado text NOT NULL, clave text NOT NULL, huella text NOT NULL, origen text NOT NULL, paginas int, bytes bigint,
      activo_en timestamptz, baja_en timestamptz, baja_por uuid, motivo_baja text, objeto_borrado_en timestamptz,
      CONSTRAINT documentos_titular_pk PRIMARY KEY (id),
      CONSTRAINT documentos_titular_clave_uq UNIQUE (clave),
      CONSTRAINT documentos_titular_privada_fk FOREIGN KEY (empresa_id, privada_id) REFERENCES privadas (empresa_id, id),
      CONSTRAINT documentos_titular_titular_fk FOREIGN KEY (privada_id, titular_id) REFERENCES titulares (privada_id, id),
      CONSTRAINT documentos_titular_creado_fk FOREIGN KEY (empresa_id, creado_por) REFERENCES usuarios (empresa_id, id),
      CONSTRAINT documentos_titular_baja_fk FOREIGN KEY (empresa_id, baja_por) REFERENCES usuarios (empresa_id, id),
      CONSTRAINT documentos_titular_clase_ck CHECK (clase IN ('ine', 'comprobante_domicilio', 'contrato_arrendamiento')),
      CONSTRAINT documentos_titular_origen_ck CHECK ((origen = 'pdf' AND paginas IS NULL) OR (origen = 'fotos' AND paginas BETWEEN 1 AND 20)),
      CONSTRAINT documentos_titular_estado_ck CHECK (
        (estado IN ('pendiente', 'fallido') AND activo_en IS NULL AND baja_en IS NULL)
        OR (estado = 'activo' AND activo_en IS NOT NULL AND bytes > 0 AND baja_en IS NULL AND objeto_borrado_en IS NULL)
        OR (estado = 'reemplazado' AND baja_en IS NOT NULL AND baja_por IS NOT NULL)
        OR (estado = 'eliminado' AND baja_en IS NOT NULL AND baja_por IS NOT NULL AND motivo_baja IS NOT NULL)))`);
    await q.query("CREATE UNIQUE INDEX IF NOT EXISTS documentos_titular_activo_uq ON documentos_titular (titular_id, clase) WHERE estado = 'activo'");
    await q.query('CREATE INDEX IF NOT EXISTS documentos_titular_titular ON documentos_titular (privada_id, titular_id)');
    await q.query('GRANT SELECT, INSERT, UPDATE ON documentos_titular TO keyloop_app');
    await q.query('ALTER TABLE documentos_titular ENABLE ROW LEVEL SECURITY');
    await q.query('ALTER TABLE documentos_titular FORCE ROW LEVEL SECURITY');
    const operativa = 'empresa_id = app_empresa() AND privada_id = ANY(app_privadas())';
    for (const p of ['aislamiento', 'residente_select', 'residente_insert', 'residente_update', 'residente_delete']) await q.query(`DROP POLICY IF EXISTS ${p} ON documentos_titular`);
    await q.query(`CREATE POLICY aislamiento ON documentos_titular TO keyloop_app USING (${operativa}) WITH CHECK (${operativa})`);
    const nada = 'NOT app_es_residente()';
    await q.query(`CREATE POLICY residente_select ON documentos_titular AS RESTRICTIVE FOR SELECT TO keyloop_app USING (${nada})`);
    await q.query(`CREATE POLICY residente_insert ON documentos_titular AS RESTRICTIVE FOR INSERT TO keyloop_app WITH CHECK (${nada})`);
    await q.query(`CREATE POLICY residente_update ON documentos_titular AS RESTRICTIVE FOR UPDATE TO keyloop_app USING (${nada}) WITH CHECK (${nada})`);
    await q.query(`CREATE POLICY residente_delete ON documentos_titular AS RESTRICTIVE FOR DELETE TO keyloop_app USING (${nada})`);
  }

  public async down(q: QueryRunner): Promise<void> {
    // Con FORCE el dueño no ve filas: se quita para comprobar, en el mismo DO (si falla, se revierte con él).
    await q.query(`DO $$ DECLARE hay boolean; BEGIN
      IF to_regclass('public.documentos_titular') IS NOT NULL THEN
        EXECUTE 'ALTER TABLE documentos_titular NO FORCE ROW LEVEL SECURITY';
        EXECUTE 'SELECT EXISTS (SELECT 1 FROM documentos_titular)' INTO hay;
        IF hay THEN
          RAISE EXCEPTION 'Hay documentos de titulares: no se revierte la migración' USING ERRCODE = '55000';
        END IF;
        EXECUTE 'DROP TABLE documentos_titular';
      END IF;
    END $$`);
  }
}
