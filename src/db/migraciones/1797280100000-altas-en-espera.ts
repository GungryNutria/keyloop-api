import { MigrationInterface, QueryRunner } from 'typeorm';
import { comoAcceso, definer } from '../sql-residente';

/**
 * Documentos en el alta (spec 050, F1).
 * - `altas_en_espera`: la ancla de un alta que todavía no existe. Su `id` es el `altaId` que genera la web; con él se suben los documentos antes del
 *   cobro y, al confirmar el alta, se ligan al titular nuevo (`titular_id`, `ligada_en`). `expira_en` es dato (24 h en la caja): pasado, ya no se
 *   usa y la purga deja la ancla sin datos personales (`nombre`, `unidad_id`) y marca `purgada_en` cuando ya no queda ningún objeto suyo.
 * - `documentos_titular`: `titular_id` deja de ser obligatorio; un documento del alta lleva `alta_id` y el estado `en_espera` (vigente, sin titular).
 *   Al ligar pasa a `activo` con su `titular_id`; lo que nadie ligó, la purga lo deja `fallido` con su objeto borrado.
 * - Archivo `adicional` (A4): para cualquier titular, con `descripcion` obligatoria; puede haber varios vigentes (el tope de 5 lo pone la API con el
 *   titular o la ancla bloqueados), así que no entra en los únicos por clase.
 * - `altas_en_espera_vencidas()`: las privadas con anclas por purgar. SECURITY DEFINER de `keyloop_acceso`, solo ids (patrón `documentos_privadas()`);
 *   lo demás lo hace la tarea con el contexto de cada privada.
 * `down` falla con 55000 si ya hay altas en espera: se perdería a quién iba cada documento.
 */
const A = 'altas_en_espera';
const D = 'documentos_titular';
const VENCIDAS = 'altas_en_espera_vencidas()';
const FIRMADOS = "'aviso_privacidad', 'reglamento'";
const clases = (subidos: string) => `CHECK ((origen = 'firma' AND clase IN (${FIRMADOS})) OR (origen <> 'firma' AND clase IN (${subidos})))`;
const SUBIDOS_ANTES = "'ine', 'comprobante_domicilio', 'contrato_arrendamiento'";

const ESTADO_NUEVO = `(
  (estado IN ('pendiente', 'fallido') AND activo_en IS NULL AND baja_en IS NULL)
  OR (estado = 'activo' AND titular_id IS NOT NULL AND activo_en IS NOT NULL AND bytes > 0 AND baja_en IS NULL AND objeto_borrado_en IS NULL)
  OR (estado = 'en_espera' AND titular_id IS NULL AND alta_id IS NOT NULL AND activo_en IS NOT NULL AND bytes > 0 AND baja_en IS NULL AND objeto_borrado_en IS NULL)
  OR (estado = 'reemplazado' AND baja_en IS NOT NULL AND baja_por IS NOT NULL)
  OR (estado = 'eliminado' AND baja_en IS NOT NULL AND baja_por IS NOT NULL AND motivo_baja IS NOT NULL))`;
const ESTADO_ANTES = `(
  (estado IN ('pendiente', 'fallido') AND activo_en IS NULL AND baja_en IS NULL)
  OR (estado = 'activo' AND activo_en IS NOT NULL AND bytes > 0 AND baja_en IS NULL AND objeto_borrado_en IS NULL)
  OR (estado = 'reemplazado' AND baja_en IS NOT NULL AND baja_por IS NOT NULL)
  OR (estado = 'eliminado' AND baja_en IS NOT NULL AND baja_por IS NOT NULL AND motivo_baja IS NOT NULL))`;

export class AltasEnEspera1797280100000 implements MigrationInterface {
  name = 'AltasEnEspera1797280100000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE TABLE IF NOT EXISTS ${A} (
      creado_en timestamptz NOT NULL DEFAULT now(), creado_por uuid NOT NULL, actualizado_en timestamptz NOT NULL DEFAULT now(), actualizado_por uuid,
      id uuid NOT NULL, empresa_id uuid NOT NULL, privada_id uuid NOT NULL,
      tipo text NOT NULL, tenencia text, nombre text, unidad_id uuid, expira_en timestamptz NOT NULL,
      titular_id uuid, ligada_en timestamptz, purgada_en timestamptz,
      CONSTRAINT ${A}_pk PRIMARY KEY (id),
      CONSTRAINT ${A}_privada_id_uq UNIQUE (privada_id, id),
      CONSTRAINT ${A}_privada_fk FOREIGN KEY (empresa_id, privada_id) REFERENCES privadas (empresa_id, id),
      CONSTRAINT ${A}_creado_fk FOREIGN KEY (empresa_id, creado_por) REFERENCES usuarios (empresa_id, id),
      CONSTRAINT ${A}_unidad_fk FOREIGN KEY (privada_id, unidad_id) REFERENCES unidades (privada_id, id),
      CONSTRAINT ${A}_titular_fk FOREIGN KEY (privada_id, titular_id) REFERENCES titulares (privada_id, id),
      CONSTRAINT ${A}_tipo_ck CHECK (tipo IN ('residente', 'proveedor', 'escolar', 'visita_programada', 'personal_especial')),
      CONSTRAINT ${A}_tenencia_ck CHECK (tenencia IS NULL OR tenencia IN ('propietario', 'inquilino')),
      CONSTRAINT ${A}_vida_ck CHECK (expira_en > creado_en),
      CONSTRAINT ${A}_ligada_ck CHECK ((titular_id IS NULL) = (ligada_en IS NULL)),
      CONSTRAINT ${A}_purgada_ck CHECK (purgada_en IS NULL OR (nombre IS NULL AND unidad_id IS NULL)))`);
    await q.query(`CREATE INDEX IF NOT EXISTS ${A}_por_purgar ON ${A} (expira_en) WHERE purgada_en IS NULL`);
    await q.query(`CREATE UNIQUE INDEX IF NOT EXISTS ${A}_titular_uq ON ${A} (titular_id) WHERE titular_id IS NOT NULL`);
    await q.query(`ALTER TABLE ${A} ENABLE ROW LEVEL SECURITY`);
    await q.query(`ALTER TABLE ${A} FORCE ROW LEVEL SECURITY`);
    for (const p of ['aislamiento', 'acceso', 'residente_select', 'residente_insert', 'residente_update', 'residente_delete']) await q.query(`DROP POLICY IF EXISTS ${p} ON ${A}`);
    const operativa = 'empresa_id = app_empresa() AND privada_id = ANY(app_privadas())';
    await q.query(`CREATE POLICY aislamiento ON ${A} TO keyloop_app USING (${operativa}) WITH CHECK (${operativa})`);
    await q.query(`CREATE POLICY acceso ON ${A} FOR SELECT TO keyloop_acceso USING (true)`);
    const nada = 'NOT app_es_residente()';
    await q.query(`CREATE POLICY residente_select ON ${A} AS RESTRICTIVE FOR SELECT TO keyloop_app USING (${nada})`);
    await q.query(`CREATE POLICY residente_insert ON ${A} AS RESTRICTIVE FOR INSERT TO keyloop_app WITH CHECK (${nada})`);
    await q.query(`CREATE POLICY residente_update ON ${A} AS RESTRICTIVE FOR UPDATE TO keyloop_app USING (${nada}) WITH CHECK (${nada})`);
    await q.query(`CREATE POLICY residente_delete ON ${A} AS RESTRICTIVE FOR DELETE TO keyloop_app USING (${nada})`);
    await q.query(`GRANT SELECT, INSERT, UPDATE ON ${A} TO keyloop_app`);
    await q.query(`GRANT SELECT (empresa_id, privada_id, expira_en, purgada_en) ON ${A} TO keyloop_acceso`);

    await q.query(`ALTER TABLE ${D} ALTER COLUMN titular_id DROP NOT NULL`);
    await q.query(`ALTER TABLE ${D} ADD COLUMN IF NOT EXISTS alta_id uuid`);
    await q.query(`ALTER TABLE ${D} DROP CONSTRAINT IF EXISTS ${D}_alta_fk`);
    await q.query(`ALTER TABLE ${D} ADD CONSTRAINT ${D}_alta_fk FOREIGN KEY (privada_id, alta_id) REFERENCES ${A} (privada_id, id)`);
    await q.query(`ALTER TABLE ${D} DROP CONSTRAINT IF EXISTS ${D}_dueno_ck`);
    await q.query(`ALTER TABLE ${D} ADD CONSTRAINT ${D}_dueno_ck CHECK (titular_id IS NOT NULL OR alta_id IS NOT NULL)`);
    await q.query(`ALTER TABLE ${D} DROP CONSTRAINT IF EXISTS ${D}_estado_ck`);
    await q.query(`ALTER TABLE ${D} ADD CONSTRAINT ${D}_estado_ck CHECK ${ESTADO_NUEVO}`);
    await q.query(`ALTER TABLE ${D} ADD COLUMN IF NOT EXISTS descripcion text`);
    await q.query(`ALTER TABLE ${D} DROP CONSTRAINT IF EXISTS ${D}_clase_ck`);
    await q.query(`ALTER TABLE ${D} ADD CONSTRAINT ${D}_clase_ck ${clases(`${SUBIDOS_ANTES}, 'adicional'`)}`);
    await q.query(`ALTER TABLE ${D} DROP CONSTRAINT IF EXISTS ${D}_descripcion_ck`);
    await q.query(`ALTER TABLE ${D} ADD CONSTRAINT ${D}_descripcion_ck CHECK ((clase = 'adicional') = (descripcion IS NOT NULL) AND (descripcion IS NULL OR char_length(descripcion) BETWEEN 1 AND 40))`);
    await q.query(`DROP INDEX IF EXISTS ${D}_activo_uq`);
    await q.query(`CREATE UNIQUE INDEX ${D}_activo_uq ON ${D} (titular_id, clase) WHERE estado = 'activo' AND origen <> 'firma' AND clase <> 'adicional'`);
    await q.query(`CREATE UNIQUE INDEX IF NOT EXISTS ${D}_espera_uq ON ${D} (privada_id, alta_id, clase) WHERE estado = 'en_espera' AND clase <> 'adicional'`);
    await q.query(`CREATE INDEX IF NOT EXISTS ${D}_alta ON ${D} (privada_id, alta_id) WHERE alta_id IS NOT NULL`);

    await comoAcceso(q, async () => {
      await q.query(`DROP FUNCTION IF EXISTS ${VENCIDAS}`);
      await q.query(`CREATE FUNCTION ${VENCIDAS} RETURNS TABLE (empresa_id uuid, privada_id uuid) STABLE ${definer} AS $$
        BEGIN RETURN QUERY SELECT DISTINCT a.empresa_id, a.privada_id FROM ${A} a WHERE a.purgada_en IS NULL AND a.expira_en <= now() ORDER BY a.privada_id; END $$`);
    });
    await q.query(`REVOKE ALL ON FUNCTION ${VENCIDAS} FROM PUBLIC`);
    await q.query(`GRANT EXECUTE ON FUNCTION ${VENCIDAS} TO keyloop_app`);
  }

  public async down(q: QueryRunner): Promise<void> {
    // Con FORCE el dueño no ve filas: se quita para comprobar, en el mismo DO (si falla, se revierte con él).
    await q.query(`DO $$ DECLARE hay boolean; BEGIN
      IF to_regclass('public.${A}') IS NOT NULL THEN
        EXECUTE 'ALTER TABLE ${A} NO FORCE ROW LEVEL SECURITY';
        EXECUTE 'ALTER TABLE ${D} NO FORCE ROW LEVEL SECURITY';
        EXECUTE 'SELECT EXISTS (SELECT 1 FROM ${A}) OR EXISTS (SELECT 1 FROM ${D} WHERE alta_id IS NOT NULL OR titular_id IS NULL OR clase = ''adicional'')' INTO hay;
        IF hay THEN
          RAISE EXCEPTION 'Hay altas en espera o archivos adicionales: no se revierte la migración' USING ERRCODE = '55000';
        END IF;
        EXECUTE 'ALTER TABLE ${D} FORCE ROW LEVEL SECURITY';
      END IF;
    END $$`);
    await comoAcceso(q, async () => {
      await q.query(`DROP FUNCTION IF EXISTS ${VENCIDAS}`);
    });
    await q.query(`DROP INDEX IF EXISTS ${D}_alta`);
    await q.query(`DROP INDEX IF EXISTS ${D}_espera_uq`);
    await q.query(`DROP INDEX IF EXISTS ${D}_activo_uq`);
    await q.query(`CREATE UNIQUE INDEX ${D}_activo_uq ON ${D} (titular_id, clase) WHERE estado = 'activo' AND origen <> 'firma'`);
    await q.query(`ALTER TABLE ${D} DROP CONSTRAINT IF EXISTS ${D}_descripcion_ck`);
    await q.query(`ALTER TABLE ${D} DROP CONSTRAINT IF EXISTS ${D}_clase_ck`);
    await q.query(`ALTER TABLE ${D} ADD CONSTRAINT ${D}_clase_ck ${clases(SUBIDOS_ANTES)}`);
    await q.query(`ALTER TABLE ${D} DROP COLUMN IF EXISTS descripcion`);
    await q.query(`ALTER TABLE ${D} DROP CONSTRAINT IF EXISTS ${D}_estado_ck`);
    await q.query(`ALTER TABLE ${D} ADD CONSTRAINT ${D}_estado_ck CHECK ${ESTADO_ANTES}`);
    await q.query(`ALTER TABLE ${D} DROP CONSTRAINT IF EXISTS ${D}_dueno_ck`);
    await q.query(`ALTER TABLE ${D} DROP CONSTRAINT IF EXISTS ${D}_alta_fk`);
    await q.query(`ALTER TABLE ${D} DROP COLUMN IF EXISTS alta_id`);
    await q.query(`ALTER TABLE ${D} ALTER COLUMN titular_id SET NOT NULL`);
    await q.query(`DROP TABLE IF EXISTS ${A}`);
  }
}
