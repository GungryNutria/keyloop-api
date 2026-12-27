import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Inventario de TAGs (spec 041, I2). Aditiva e idempotente:
 * - `inventario_tags`: el plástico, una fila por número y privada (`tags` es cada entrega a una persona). Estados `libre`, `entregado`,
 *   `bloqueado` (con motivo) y `retirado` (se deshizo su bloque). `origen` y `estado_desde` se guardan desde ahora para el conteo del cierre.
 * - `inventario_bloques`: cada alta por bloque, con su `Idempotency-Key`.
 * - Los números que ya existen entran como `entregado`: ninguno nace libre, porque no se sabe cuáles hay en la caja. La caja no vende TAGs
 *   nuevos hasta registrar bloques.
 * SELECT, INSERT y UPDATE (sin DELETE). RLS por privada; el residente no las ve ni las escribe.
 * `down` falla con 55000 si ya hay bloques o algún número que no esté entregado: perdería lo capturado.
 */
export class InventarioTags1797279200000 implements MigrationInterface {
  name = 'InventarioTags1797279200000';

  public async up(q: QueryRunner): Promise<void> {
    const auditoria = 'creado_en timestamptz NOT NULL DEFAULT now(), creado_por uuid, actualizado_en timestamptz NOT NULL DEFAULT now(), actualizado_por uuid';
    await q.query(`CREATE TABLE IF NOT EXISTS inventario_bloques (
      ${auditoria}, id uuid NOT NULL DEFAULT gen_random_uuid(), empresa_id uuid NOT NULL, privada_id uuid NOT NULL,
      primero char(8) NOT NULL, ultimo char(8) NOT NULL, agregados integer NOT NULL, quitados integer NOT NULL DEFAULT 0, idempotency_key text NOT NULL, deshecho_en timestamptz, deshecho_por uuid,
      CONSTRAINT inventario_bloques_pk PRIMARY KEY (id),
      CONSTRAINT inventario_bloques_privada_uq UNIQUE (privada_id, id),
      CONSTRAINT inventario_bloques_llave_uq UNIQUE (privada_id, idempotency_key),
      CONSTRAINT inventario_bloques_privada_fk FOREIGN KEY (empresa_id, privada_id) REFERENCES privadas (empresa_id, id),
      CONSTRAINT inventario_bloques_creado_fk FOREIGN KEY (empresa_id, creado_por) REFERENCES usuarios (empresa_id, id),
      CONSTRAINT inventario_bloques_deshecho_fk FOREIGN KEY (empresa_id, deshecho_por) REFERENCES usuarios (empresa_id, id),
      CONSTRAINT inventario_bloques_rango_ck CHECK (primero ~ '^[0-9]{8}$' AND ultimo ~ '^[0-9]{8}$' AND ultimo::int - primero::int BETWEEN 0 AND 999 AND agregados BETWEEN 0 AND ultimo::int - primero::int + 1 AND quitados BETWEEN 0 AND agregados))`);
    await q.query(`CREATE TABLE IF NOT EXISTS inventario_tags (
      ${auditoria}, id uuid NOT NULL DEFAULT gen_random_uuid(), empresa_id uuid NOT NULL, privada_id uuid NOT NULL,
      numero char(8) NOT NULL, numero_rev text GENERATED ALWAYS AS (reverse(numero)) STORED, estado text NOT NULL, estado_desde timestamptz NOT NULL DEFAULT now(),
      motivo_bloqueo text, origen text NOT NULL, bloque_id uuid,
      CONSTRAINT inventario_tags_pk PRIMARY KEY (id),
      CONSTRAINT inventario_tags_numero_uq UNIQUE (privada_id, numero),
      CONSTRAINT inventario_tags_privada_fk FOREIGN KEY (empresa_id, privada_id) REFERENCES privadas (empresa_id, id),
      CONSTRAINT inventario_tags_bloque_fk FOREIGN KEY (privada_id, bloque_id) REFERENCES inventario_bloques (privada_id, id),
      CONSTRAINT inventario_tags_numero_ck CHECK (numero ~ '^[0-9]{8}$'),
      CONSTRAINT inventario_tags_estado_ck CHECK (estado IN ('libre', 'entregado', 'bloqueado', 'retirado')),
      CONSTRAINT inventario_tags_motivo_ck CHECK ((estado = 'bloqueado') = (motivo_bloqueo IS NOT NULL) AND (motivo_bloqueo IS NULL OR motivo_bloqueo IN ('perdido', 'robado', 'danado'))),
      CONSTRAINT inventario_tags_origen_ck CHECK (origen IN ('existente', 'importacion', 'bloque') AND (origen = 'bloque') = (bloque_id IS NOT NULL)))`);
    await q.query('CREATE INDEX IF NOT EXISTS inventario_tags_rev ON inventario_tags (privada_id, numero_rev text_pattern_ops)');
    await q.query('CREATE INDEX IF NOT EXISTS inventario_tags_bloque ON inventario_tags (privada_id, bloque_id) WHERE bloque_id IS NOT NULL');

    const operativa = 'empresa_id = app_empresa() AND privada_id = ANY(app_privadas())';
    const nada = 'NOT app_es_residente()';
    for (const t of ['inventario_bloques', 'inventario_tags']) {
      await q.query(`GRANT SELECT, INSERT, UPDATE ON ${t} TO keyloop_app`);
      await q.query(`ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY`);
      for (const p of ['aislamiento', 'residente_select', 'residente_insert', 'residente_update', 'residente_delete']) await q.query(`DROP POLICY IF EXISTS ${p} ON ${t}`);
      await q.query(`CREATE POLICY aislamiento ON ${t} TO keyloop_app USING (${operativa}) WITH CHECK (${operativa})`);
      await q.query(`CREATE POLICY residente_select ON ${t} AS RESTRICTIVE FOR SELECT TO keyloop_app USING (${nada})`);
      await q.query(`CREATE POLICY residente_insert ON ${t} AS RESTRICTIVE FOR INSERT TO keyloop_app WITH CHECK (${nada})`);
      await q.query(`CREATE POLICY residente_update ON ${t} AS RESTRICTIVE FOR UPDATE TO keyloop_app USING (${nada}) WITH CHECK (${nada})`);
      await q.query(`CREATE POLICY residente_delete ON ${t} AS RESTRICTIVE FOR DELETE TO keyloop_app USING (${nada})`);
    }
    // Con FORCE el dueño no ve filas ni las escribe: se quita solo para copiar, en el mismo DO (si falla, se revierte con él).
    await q.query(`DO $$ BEGIN
      EXECUTE 'ALTER TABLE tags NO FORCE ROW LEVEL SECURITY';
      EXECUTE 'ALTER TABLE inventario_tags NO FORCE ROW LEVEL SECURITY';
      INSERT INTO inventario_tags (empresa_id, privada_id, numero, estado, estado_desde, origen)
        SELECT empresa_id, privada_id, numero, 'entregado', creado_en, 'existente' FROM tags WHERE asignacion_actual ORDER BY privada_id, numero
        ON CONFLICT (privada_id, numero) DO NOTHING;
      EXECUTE 'ALTER TABLE tags FORCE ROW LEVEL SECURITY';
      EXECUTE 'ALTER TABLE inventario_tags FORCE ROW LEVEL SECURITY';
      EXECUTE 'ALTER TABLE inventario_bloques FORCE ROW LEVEL SECURITY';
    END $$`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DO $$ DECLARE hay boolean; BEGIN
      IF to_regclass('public.inventario_tags') IS NOT NULL THEN
        EXECUTE 'ALTER TABLE inventario_tags NO FORCE ROW LEVEL SECURITY';
        EXECUTE 'ALTER TABLE inventario_bloques NO FORCE ROW LEVEL SECURITY';
        EXECUTE 'SELECT EXISTS (SELECT 1 FROM inventario_bloques) OR EXISTS (SELECT 1 FROM inventario_tags WHERE estado <> ''entregado'')' INTO hay;
        IF hay THEN
          RAISE EXCEPTION 'Hay inventario de TAGs capturado: no se revierte la migración' USING ERRCODE = '55000';
        END IF;
      END IF;
    END $$`);
    await q.query('DROP TABLE IF EXISTS inventario_tags');
    await q.query('DROP TABLE IF EXISTS inventario_bloques');
  }
}
