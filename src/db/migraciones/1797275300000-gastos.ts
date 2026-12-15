import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Gastos en efectivo de la caja (spec 010, R-1, R-4, R-6; D-T1, D-T4, D-2, D-3, D-4). Escrita a mano (`migracion:crear`):
 * - Tabla `gastos`: folio por privada (serie `gasto` de `series_folio`, por upsert en el alta: sin siembra, D-3), monto en
 *   centavos > 0, concepto (≤ 120), autorizó (≤ 80), estado `registrado` | `cancelado` con los datos de la cancelación
 *   (motivo ≤ 300) todos o ninguno. Siempre efectivo: no hay columna de método. Sin `fecha_operacion`: el día es el de `creado_en`.
 * - RLS `ENABLE` + `FORCE`, política `aislamiento` por empresa y privada, las 4 `residente_*` AS RESTRICTIVE (D-T1) y
 *   `GRANT` sin `DELETE`: un gasto se cancela, nunca se borra.
 * - `solicitudes`: tipo nuevo `gasto_cancelacion` con su FK tipada `gasto_id` (D-T4), su CHECK y a lo más una pendiente por gasto.
 * `down` es simétrico: falla si ya hay gastos (no borra dinero registrado en silencio).
 */
export class Gastos1797275300000 implements MigrationInterface {
  name = 'Gastos1797275300000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE TABLE gastos (
      creado_en timestamptz NOT NULL DEFAULT now(), creado_por uuid, actualizado_en timestamptz NOT NULL DEFAULT now(), actualizado_por uuid,
      id uuid NOT NULL DEFAULT gen_random_uuid(), empresa_id uuid NOT NULL, privada_id uuid NOT NULL,
      folio bigint NOT NULL, monto_centavos bigint NOT NULL, concepto text NOT NULL, autorizo text, usuario_id uuid NOT NULL,
      estado text NOT NULL DEFAULT 'registrado', idempotency_key text NOT NULL,
      cancelado_en timestamptz, cancelado_por uuid, cancelado_motivo text, cancelado_autorizo_por uuid,
      CONSTRAINT gastos_pk PRIMARY KEY (id),
      CONSTRAINT gastos_privada_id_uq UNIQUE (privada_id, id),
      CONSTRAINT gastos_privada_fk FOREIGN KEY (empresa_id, privada_id) REFERENCES privadas (empresa_id, id),
      CONSTRAINT gastos_usuario_id_fk FOREIGN KEY (empresa_id, usuario_id) REFERENCES usuarios (empresa_id, id),
      CONSTRAINT gastos_cancelado_por_fk FOREIGN KEY (empresa_id, cancelado_por) REFERENCES usuarios (empresa_id, id),
      CONSTRAINT gastos_cancelado_autorizo_por_fk FOREIGN KEY (empresa_id, cancelado_autorizo_por) REFERENCES usuarios (empresa_id, id),
      CONSTRAINT gastos_folio_ck CHECK (folio >= 1),
      CONSTRAINT gastos_monto_ck CHECK (monto_centavos > 0),
      CONSTRAINT gastos_concepto_ck CHECK (btrim(concepto) <> '' AND char_length(concepto) <= 120),
      CONSTRAINT gastos_autorizo_ck CHECK (autorizo IS NULL OR char_length(autorizo) <= 80),
      CONSTRAINT gastos_estado_ck CHECK (
        (estado = 'registrado' AND num_nonnulls(cancelado_en, cancelado_por, cancelado_motivo, cancelado_autorizo_por) = 0)
        OR (estado = 'cancelado' AND num_nonnulls(cancelado_en, cancelado_por, cancelado_motivo, cancelado_autorizo_por) = 4
            AND btrim(cancelado_motivo) <> '' AND char_length(cancelado_motivo) <= 300)))`);
    await q.query('CREATE UNIQUE INDEX gastos_folio_uq ON gastos (privada_id, folio)');
    await q.query('CREATE UNIQUE INDEX gastos_idempotencia_uq ON gastos (privada_id, idempotency_key)');
    // La lista del día filtra por límites de `creado_en` en la zona de la privada (D-T2).
    await q.query('CREATE INDEX gastos_creado ON gastos (privada_id, creado_en)');

    await q.query('GRANT SELECT, INSERT, UPDATE ON gastos TO keyloop_app');
    await q.query('ALTER TABLE gastos ENABLE ROW LEVEL SECURITY');
    await q.query('ALTER TABLE gastos FORCE ROW LEVEL SECURITY');
    const operativa = 'empresa_id = app_empresa() AND privada_id = ANY(app_privadas())';
    await q.query(`CREATE POLICY aislamiento ON gastos TO keyloop_app USING (${operativa}) WITH CHECK (${operativa})`);
    // Igual que `1795733700000-residentes`: el residente no ve ni escribe gastos.
    const nada = 'NOT app_es_residente()';
    await q.query(`CREATE POLICY residente_select ON gastos AS RESTRICTIVE FOR SELECT TO keyloop_app USING (${nada})`);
    await q.query(`CREATE POLICY residente_insert ON gastos AS RESTRICTIVE FOR INSERT TO keyloop_app WITH CHECK (${nada})`);
    await q.query(`CREATE POLICY residente_update ON gastos AS RESTRICTIVE FOR UPDATE TO keyloop_app USING (${nada}) WITH CHECK (${nada})`);
    await q.query(`CREATE POLICY residente_delete ON gastos AS RESTRICTIVE FOR DELETE TO keyloop_app USING (${nada})`);

    await q.query('ALTER TABLE solicitudes ADD COLUMN gasto_id uuid');
    await q.query('ALTER TABLE solicitudes ADD CONSTRAINT solicitudes_gasto_id_fk FOREIGN KEY (privada_id, gasto_id) REFERENCES gastos (privada_id, id)');
    await q.query('ALTER TABLE solicitudes DROP CONSTRAINT solicitudes_tipo_ck');
    await q.query(`ALTER TABLE solicitudes ADD CONSTRAINT solicitudes_tipo_ck CHECK (tipo IN (${lista([...TIPOS_SOLICITUD, 'gasto_cancelacion'])}))`);
    await q.query(`ALTER TABLE solicitudes ADD CONSTRAINT solicitudes_gasto_ck CHECK (
      (tipo <> 'gasto_cancelacion' AND gasto_id IS NULL) OR (tipo = 'gasto_cancelacion' AND gasto_id IS NOT NULL AND ticket_id IS NULL AND tag_id IS NULL))`);
    await q.query("CREATE UNIQUE INDEX solicitudes_gasto_pendiente_uq ON solicitudes (gasto_id) WHERE tipo = 'gasto_cancelacion' AND estado = 'pendiente'");
  }

  public async down(q: QueryRunner): Promise<void> {
    // Con FORCE el dueño tampoco ve filas (no tiene política): se quita FORCE para que la comprobación vea los gastos reales.
    await q.query('ALTER TABLE gastos NO FORCE ROW LEVEL SECURITY');
    await q.query("DO $$ BEGIN IF EXISTS (SELECT 1 FROM gastos) THEN RAISE EXCEPTION 'Hay gastos registrados: no se revierte la migración de gastos' USING ERRCODE = '55000'; END IF; END $$");
    await q.query('DROP INDEX solicitudes_gasto_pendiente_uq');
    await q.query('ALTER TABLE solicitudes DROP CONSTRAINT solicitudes_gasto_ck');
    await q.query('ALTER TABLE solicitudes DROP CONSTRAINT solicitudes_tipo_ck');
    await q.query(`ALTER TABLE solicitudes ADD CONSTRAINT solicitudes_tipo_ck CHECK (tipo IN (${lista(TIPOS_SOLICITUD)}))`);
    await q.query('ALTER TABLE solicitudes DROP CONSTRAINT solicitudes_gasto_id_fk');
    await q.query('ALTER TABLE solicitudes DROP COLUMN gasto_id');
    // Las políticas, índices y GRANT se van con la tabla. Sin gastos no hay serie `gasto` (se crea en la misma transacción del alta).
    await q.query('DROP TABLE gastos');
  }
}

/** Los tipos de `1795716400000-restricciones` (`solicitudes_tipo_ck`). */
const TIPOS_SOLICITUD = ['anulacion', 'descuento_libre', 'activacion_reposicion'];
const lista = (xs: string[]): string => xs.map((x) => `'${x}'`).join(', ');
