import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Solicitud de suspensión con reembolso (spec 019, T-0 complementario). Escrita a mano, idempotente (IF [NOT] EXISTS, DROP antes
 * de cada CHECK, política o índice); `down` es simétrico y falla si ya hay datos que perdería (no borra dinero en silencio):
 * - `solicitudes`: tipo nuevo `suspension` (motivo = justificación) con la FK tipada `unidad_id` (la casa, en una privada por casa) y
 *   su CHECK por tipo: una suspensión lleva exactamente uno de `tag_id` o `unidad_id`, sin ticket ni monto. A lo más una pendiente
 *   por TAG y una por casa (índices únicos parciales; el choque es 409 `SOLICITUD_PENDIENTE`).
 * - Tabla `reembolsos`: el dinero que se devuelve al aprobar la suspensión (P2: se entrega al aprobar). Monto > 0 y ≤ el sugerido,
 *   método efectivo o transferencia, los tickets de donde sale (`ticket_ids`: un ticket reembolsado no se anula) y quién lo pidió y
 *   quién lo autorizó (distintos: P1, sin autoaprobación). RLS `ENABLE` + `FORCE`, política `aislamiento`, las 4 `residente_*` AS
 *   RESTRICTIVE y `GRANT` de solo `SELECT, INSERT` (un reembolso no se edita ni se borra).
 * - `cierres_caja.reembolsos_efectivo_centavos` (≥ 0, 0 por omisión) y el CHECK del esperado: saldo inicial + efectivo − gastos −
 *   reembolsos en efectivo. El snapshot `resumen` acepta la versión 2 (con reembolsos).
 */
export class SolicitudSuspension1797276000000 implements MigrationInterface {
  name = 'SolicitudSuspension1797276000000';

  public async up(q: QueryRunner): Promise<void> {
    // --- solicitudes ---
    await q.query('ALTER TABLE solicitudes ADD COLUMN IF NOT EXISTS unidad_id uuid');
    await q.query('ALTER TABLE solicitudes DROP CONSTRAINT IF EXISTS solicitudes_unidad_id_fk');
    await q.query('ALTER TABLE solicitudes ADD CONSTRAINT solicitudes_unidad_id_fk FOREIGN KEY (privada_id, unidad_id) REFERENCES unidades (privada_id, id)');
    await q.query('ALTER TABLE solicitudes DROP CONSTRAINT IF EXISTS solicitudes_tipo_ck');
    await q.query(`ALTER TABLE solicitudes ADD CONSTRAINT solicitudes_tipo_ck CHECK (tipo IN (${lista([...TIPOS_SOLICITUD, 'suspension'])}))`);
    await q.query('ALTER TABLE solicitudes DROP CONSTRAINT IF EXISTS solicitudes_suspension_ck');
    await q.query(`ALTER TABLE solicitudes ADD CONSTRAINT solicitudes_suspension_ck CHECK (
      (tipo <> 'suspension' AND unidad_id IS NULL)
      OR (tipo = 'suspension' AND num_nonnulls(tag_id, unidad_id) = 1 AND ticket_id IS NULL AND monto_centavos IS NULL))`);
    await q.query('DROP INDEX IF EXISTS solicitudes_suspension_tag_pendiente_uq');
    await q.query("CREATE UNIQUE INDEX solicitudes_suspension_tag_pendiente_uq ON solicitudes (tag_id) WHERE tipo = 'suspension' AND estado = 'pendiente'");
    await q.query('DROP INDEX IF EXISTS solicitudes_suspension_unidad_pendiente_uq');
    await q.query("CREATE UNIQUE INDEX solicitudes_suspension_unidad_pendiente_uq ON solicitudes (unidad_id) WHERE tipo = 'suspension' AND estado = 'pendiente'");

    // --- reembolsos ---
    await q.query(`CREATE TABLE IF NOT EXISTS reembolsos (
      creado_en timestamptz NOT NULL DEFAULT now(), creado_por uuid, actualizado_en timestamptz NOT NULL DEFAULT now(), actualizado_por uuid,
      id uuid NOT NULL DEFAULT gen_random_uuid(), empresa_id uuid NOT NULL, privada_id uuid NOT NULL, solicitud_id uuid NOT NULL,
      tag_id uuid, unidad_id uuid, monto_centavos bigint NOT NULL, sugerido_centavos bigint NOT NULL, metodo text NOT NULL,
      ticket_ids uuid[] NOT NULL, desde_mes date NOT NULL, hasta_mes date NOT NULL, meses integer NOT NULL,
      solicitado_por uuid NOT NULL, autorizo_por uuid NOT NULL,
      CONSTRAINT reembolsos_pk PRIMARY KEY (id),
      CONSTRAINT reembolsos_privada_id_uq UNIQUE (privada_id, id),
      CONSTRAINT reembolsos_solicitud_uq UNIQUE (solicitud_id),
      CONSTRAINT reembolsos_privada_fk FOREIGN KEY (empresa_id, privada_id) REFERENCES privadas (empresa_id, id),
      CONSTRAINT reembolsos_solicitud_id_fk FOREIGN KEY (privada_id, solicitud_id) REFERENCES solicitudes (privada_id, id),
      CONSTRAINT reembolsos_tag_id_fk FOREIGN KEY (privada_id, tag_id) REFERENCES tags (privada_id, id),
      CONSTRAINT reembolsos_unidad_id_fk FOREIGN KEY (privada_id, unidad_id) REFERENCES unidades (privada_id, id),
      CONSTRAINT reembolsos_solicitado_por_fk FOREIGN KEY (empresa_id, solicitado_por) REFERENCES usuarios (empresa_id, id),
      CONSTRAINT reembolsos_autorizo_por_fk FOREIGN KEY (empresa_id, autorizo_por) REFERENCES usuarios (empresa_id, id),
      CONSTRAINT reembolsos_objetivo_ck CHECK (num_nonnulls(tag_id, unidad_id) = 1),
      CONSTRAINT reembolsos_monto_ck CHECK (monto_centavos > 0 AND monto_centavos <= sugerido_centavos),
      CONSTRAINT reembolsos_metodo_ck CHECK (metodo IN ('efectivo', 'transferencia')),
      CONSTRAINT reembolsos_tickets_ck CHECK (cardinality(ticket_ids) >= 1),
      CONSTRAINT reembolsos_meses_ck CHECK (meses >= 1 AND extract(day FROM desde_mes) = 1 AND extract(day FROM hasta_mes) = 1 AND desde_mes <= hasta_mes),
      CONSTRAINT reembolsos_dos_personas_ck CHECK (autorizo_por <> solicitado_por))`);
    // El corte del día filtra por límites de `creado_en` en la zona de la privada (spec 011, D-T2); anular busca el ticket en `ticket_ids`.
    await q.query('CREATE INDEX IF NOT EXISTS reembolsos_creado ON reembolsos (privada_id, creado_en)');
    await q.query('CREATE INDEX IF NOT EXISTS reembolsos_tickets ON reembolsos USING gin (ticket_ids)');
    await q.query('GRANT SELECT, INSERT ON reembolsos TO keyloop_app');
    await q.query('ALTER TABLE reembolsos ENABLE ROW LEVEL SECURITY');
    await q.query('ALTER TABLE reembolsos FORCE ROW LEVEL SECURITY');
    const operativa = 'empresa_id = app_empresa() AND privada_id = ANY(app_privadas())';
    await q.query('DROP POLICY IF EXISTS aislamiento ON reembolsos');
    await q.query(`CREATE POLICY aislamiento ON reembolsos TO keyloop_app USING (${operativa}) WITH CHECK (${operativa})`);
    // Igual que `1795733700000-residentes`: el residente no ve ni escribe reembolsos.
    const nada = 'NOT app_es_residente()';
    for (const p of ['select', 'insert', 'update', 'delete']) await q.query(`DROP POLICY IF EXISTS residente_${p} ON reembolsos`);
    await q.query(`CREATE POLICY residente_select ON reembolsos AS RESTRICTIVE FOR SELECT TO keyloop_app USING (${nada})`);
    await q.query(`CREATE POLICY residente_insert ON reembolsos AS RESTRICTIVE FOR INSERT TO keyloop_app WITH CHECK (${nada})`);
    await q.query(`CREATE POLICY residente_update ON reembolsos AS RESTRICTIVE FOR UPDATE TO keyloop_app USING (${nada}) WITH CHECK (${nada})`);
    await q.query(`CREATE POLICY residente_delete ON reembolsos AS RESTRICTIVE FOR DELETE TO keyloop_app USING (${nada})`);

    // --- cierres_caja ---
    await q.query('ALTER TABLE cierres_caja ADD COLUMN IF NOT EXISTS reembolsos_efectivo_centavos bigint NOT NULL DEFAULT 0');
    await q.query('ALTER TABLE cierres_caja DROP CONSTRAINT IF EXISTS cierres_caja_reembolsos_ck');
    await q.query('ALTER TABLE cierres_caja ADD CONSTRAINT cierres_caja_reembolsos_ck CHECK (reembolsos_efectivo_centavos >= 0)');
    await q.query('ALTER TABLE cierres_caja DROP CONSTRAINT IF EXISTS cierres_caja_esperado_ck');
    await q.query(`ALTER TABLE cierres_caja ADD CONSTRAINT cierres_caja_esperado_ck CHECK (
      esperado_centavos = saldo_inicial_centavos + efectivo_cobrado_centavos - gastos_efectivo_centavos - reembolsos_efectivo_centavos)`);
    await q.query('ALTER TABLE cierres_caja DROP CONSTRAINT IF EXISTS cierres_caja_resumen_ck');
    await q.query("ALTER TABLE cierres_caja ADD CONSTRAINT cierres_caja_resumen_ck CHECK (jsonb_typeof(resumen) = 'object' AND (resumen ->> 'version') IN ('1', '2'))");
  }

  public async down(q: QueryRunner): Promise<void> {
    // Con FORCE el dueño tampoco ve filas (no tiene política): se quita FORCE para que las comprobaciones vean los datos reales y se
    // vuelve a poner al final. Todo en un solo DO: si una comprobación falla, el NO FORCE se revierte con ella.
    await q.query(`DO $$ BEGIN
      EXECUTE 'ALTER TABLE cierres_caja NO FORCE ROW LEVEL SECURITY';
      EXECUTE 'ALTER TABLE solicitudes NO FORCE ROW LEVEL SECURITY';
      IF to_regclass('reembolsos') IS NOT NULL THEN
        EXECUTE 'ALTER TABLE reembolsos NO FORCE ROW LEVEL SECURITY';
        IF EXISTS (SELECT 1 FROM reembolsos) THEN
          RAISE EXCEPTION 'Hay reembolsos: no se revierte la migración de solicitud de suspensión' USING ERRCODE = '55000';
        END IF;
      END IF;
      IF EXISTS (SELECT 1 FROM solicitudes WHERE tipo = 'suspension') THEN
        RAISE EXCEPTION 'Hay solicitudes de suspensión: no se revierte la migración de solicitud de suspensión' USING ERRCODE = '55000';
      END IF;
      -- Anidado: la consulta de la columna solo se planea si la columna existe (down dos veces).
      IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'cierres_caja' AND column_name = 'reembolsos_efectivo_centavos') THEN
        IF EXISTS (SELECT 1 FROM cierres_caja WHERE reembolsos_efectivo_centavos <> 0 OR (resumen ->> 'version') <> '1') THEN
          RAISE EXCEPTION 'Hay cierres con reembolsos: no se revierte la migración de solicitud de suspensión' USING ERRCODE = '55000';
        END IF;
      END IF;
      EXECUTE 'ALTER TABLE cierres_caja FORCE ROW LEVEL SECURITY';
      EXECUTE 'ALTER TABLE solicitudes FORCE ROW LEVEL SECURITY';
    END $$`);

    await q.query('ALTER TABLE cierres_caja DROP CONSTRAINT IF EXISTS cierres_caja_resumen_ck');
    await q.query("ALTER TABLE cierres_caja ADD CONSTRAINT cierres_caja_resumen_ck CHECK (jsonb_typeof(resumen) = 'object' AND (resumen ->> 'version') = '1')");
    await q.query('ALTER TABLE cierres_caja DROP CONSTRAINT IF EXISTS cierres_caja_esperado_ck');
    await q.query('ALTER TABLE cierres_caja ADD CONSTRAINT cierres_caja_esperado_ck CHECK (esperado_centavos = saldo_inicial_centavos + efectivo_cobrado_centavos - gastos_efectivo_centavos)');
    await q.query('ALTER TABLE cierres_caja DROP CONSTRAINT IF EXISTS cierres_caja_reembolsos_ck');
    await q.query('ALTER TABLE cierres_caja DROP COLUMN IF EXISTS reembolsos_efectivo_centavos');

    // Las políticas, índices, CHECKs y GRANT se van con la tabla.
    await q.query('DROP TABLE IF EXISTS reembolsos');

    await q.query('DROP INDEX IF EXISTS solicitudes_suspension_unidad_pendiente_uq');
    await q.query('DROP INDEX IF EXISTS solicitudes_suspension_tag_pendiente_uq');
    await q.query('ALTER TABLE solicitudes DROP CONSTRAINT IF EXISTS solicitudes_suspension_ck');
    await q.query('ALTER TABLE solicitudes DROP CONSTRAINT IF EXISTS solicitudes_tipo_ck');
    await q.query(`ALTER TABLE solicitudes ADD CONSTRAINT solicitudes_tipo_ck CHECK (tipo IN (${lista(TIPOS_SOLICITUD)}))`);
    await q.query('ALTER TABLE solicitudes DROP CONSTRAINT IF EXISTS solicitudes_unidad_id_fk');
    await q.query('ALTER TABLE solicitudes DROP COLUMN IF EXISTS unidad_id');
  }
}

/** Los tipos vigentes de `solicitudes_tipo_ck` tras `1797275400000-cierres-caja`. */
const TIPOS_SOLICITUD = ['anulacion', 'descuento_libre', 'activacion_reposicion', 'gasto_cancelacion', 'cierre_ajuste'];
const lista = (xs: string[]): string => xs.map((x) => `'${x}'`).join(', ');
