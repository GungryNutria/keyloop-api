import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Cierre de caja del día y privada (spec 011, R-1, R-8, R-10; D-T1, D-T4, D-T5, D-4, D-5, D-9). Escrita a mano (`migracion:crear`):
 * - Tabla `cierres_caja`: un cierre por privada y día local (`UNIQUE (privada_id, fecha)`; el choque es 409 `DIA_CERRADO`), montos en
 *   centavos con CHECKs de las 4 fórmulas (D-1: saldo calculado = esperado − retiro), retiro ≤ contado, observaciones obligatorias si la
 *   diferencia ≠ 0 (Q5), ajuste con motivo y quién lo pidió y autorizó (todo o nada) y el snapshot `resumen` jsonb versionado.
 *   Sin `estado` ni PATCH (D-4): la fila existe solo cuando el día está cerrado.
 * - RLS `ENABLE` + `FORCE`, política `aislamiento`, las 4 `residente_*` AS RESTRICTIVE (D-T1) y `GRANT` sin `DELETE`.
 * - Índice `tickets_creado (privada_id, creado_en)` (R-8, D-9): la consulta del día filtra por límites de `creado_en` en la zona de la privada.
 * - `solicitudes`: tipo `cierre_ajuste` con su FK tipada `cierre_id` (D-T4), su CHECK (el ajuste acumulado va en `monto_centavos`) y a lo
 *   más una pendiente por cierre.
 * `down` es simétrico: falla si ya hay cierres (no borra cierres en silencio).
 */
export class CierresCaja1797275400000 implements MigrationInterface {
  name = 'CierresCaja1797275400000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE TABLE cierres_caja (
      creado_en timestamptz NOT NULL DEFAULT now(), creado_por uuid, actualizado_en timestamptz NOT NULL DEFAULT now(), actualizado_por uuid,
      id uuid NOT NULL DEFAULT gen_random_uuid(), empresa_id uuid NOT NULL, privada_id uuid NOT NULL, fecha date NOT NULL,
      saldo_inicial_centavos bigint NOT NULL, efectivo_cobrado_centavos bigint NOT NULL, gastos_efectivo_centavos bigint NOT NULL,
      esperado_centavos bigint NOT NULL, contado_centavos bigint NOT NULL, diferencia_centavos bigint NOT NULL,
      retiro_banco_centavos bigint NOT NULL, saldo_calculado_centavos bigint NOT NULL, ajuste_saldo_centavos bigint NOT NULL DEFAULT 0,
      saldo_a_continuar_centavos bigint NOT NULL, observaciones text,
      motivo_ajuste text, ajuste_solicitado_por uuid, ajuste_autorizo_por uuid, ajustado_en timestamptz,
      cerrado_por uuid NOT NULL, cerrado_en timestamptz NOT NULL DEFAULT now(), resumen jsonb NOT NULL,
      CONSTRAINT cierres_caja_pk PRIMARY KEY (id),
      CONSTRAINT cierres_caja_privada_id_uq UNIQUE (privada_id, id),
      CONSTRAINT cierres_caja_fecha_uq UNIQUE (privada_id, fecha),
      CONSTRAINT cierres_caja_privada_fk FOREIGN KEY (empresa_id, privada_id) REFERENCES privadas (empresa_id, id),
      CONSTRAINT cierres_caja_cerrado_por_fk FOREIGN KEY (empresa_id, cerrado_por) REFERENCES usuarios (empresa_id, id),
      CONSTRAINT cierres_caja_ajuste_solicitado_por_fk FOREIGN KEY (empresa_id, ajuste_solicitado_por) REFERENCES usuarios (empresa_id, id),
      CONSTRAINT cierres_caja_ajuste_autorizo_por_fk FOREIGN KEY (empresa_id, ajuste_autorizo_por) REFERENCES usuarios (empresa_id, id),
      CONSTRAINT cierres_caja_montos_ck CHECK (efectivo_cobrado_centavos >= 0 AND gastos_efectivo_centavos >= 0 AND contado_centavos >= 0
        AND retiro_banco_centavos >= 0 AND retiro_banco_centavos <= contado_centavos),
      CONSTRAINT cierres_caja_esperado_ck CHECK (esperado_centavos = saldo_inicial_centavos + efectivo_cobrado_centavos - gastos_efectivo_centavos),
      CONSTRAINT cierres_caja_diferencia_ck CHECK (diferencia_centavos = contado_centavos - esperado_centavos),
      CONSTRAINT cierres_caja_saldo_calculado_ck CHECK (saldo_calculado_centavos = esperado_centavos - retiro_banco_centavos),
      CONSTRAINT cierres_caja_saldo_a_continuar_ck CHECK (saldo_a_continuar_centavos = saldo_calculado_centavos + ajuste_saldo_centavos),
      CONSTRAINT cierres_caja_observaciones_ck CHECK (
        (observaciones IS NULL OR (btrim(observaciones) <> '' AND char_length(observaciones) <= 300))
        AND (diferencia_centavos = 0 OR observaciones IS NOT NULL)),
      CONSTRAINT cierres_caja_ajuste_ck CHECK (
        (motivo_ajuste IS NULL AND ajuste_saldo_centavos = 0 AND num_nonnulls(ajuste_solicitado_por, ajuste_autorizo_por, ajustado_en) = 0)
        OR (num_nonnulls(motivo_ajuste, ajuste_solicitado_por, ajuste_autorizo_por, ajustado_en) = 4
            AND btrim(motivo_ajuste) <> '' AND char_length(motivo_ajuste) <= 300)),
      CONSTRAINT cierres_caja_resumen_ck CHECK (jsonb_typeof(resumen) = 'object' AND (resumen ->> 'version') = '1'))`);

    await q.query('GRANT SELECT, INSERT, UPDATE ON cierres_caja TO keyloop_app');
    await q.query('ALTER TABLE cierres_caja ENABLE ROW LEVEL SECURITY');
    await q.query('ALTER TABLE cierres_caja FORCE ROW LEVEL SECURITY');
    const operativa = 'empresa_id = app_empresa() AND privada_id = ANY(app_privadas())';
    await q.query(`CREATE POLICY aislamiento ON cierres_caja TO keyloop_app USING (${operativa}) WITH CHECK (${operativa})`);
    // Igual que `1795733700000-residentes`: el residente no ve ni escribe cierres.
    const nada = 'NOT app_es_residente()';
    await q.query(`CREATE POLICY residente_select ON cierres_caja AS RESTRICTIVE FOR SELECT TO keyloop_app USING (${nada})`);
    await q.query(`CREATE POLICY residente_insert ON cierres_caja AS RESTRICTIVE FOR INSERT TO keyloop_app WITH CHECK (${nada})`);
    await q.query(`CREATE POLICY residente_update ON cierres_caja AS RESTRICTIVE FOR UPDATE TO keyloop_app USING (${nada}) WITH CHECK (${nada})`);
    await q.query(`CREATE POLICY residente_delete ON cierres_caja AS RESTRICTIVE FOR DELETE TO keyloop_app USING (${nada})`);

    // R-8, D-9: el efectivo del día y los movimientos posteriores filtran tickets por límites de `creado_en` (D-T2).
    await q.query('CREATE INDEX tickets_creado ON tickets (privada_id, creado_en)');

    await q.query('ALTER TABLE solicitudes ADD COLUMN cierre_id uuid');
    await q.query('ALTER TABLE solicitudes ADD CONSTRAINT solicitudes_cierre_id_fk FOREIGN KEY (privada_id, cierre_id) REFERENCES cierres_caja (privada_id, id)');
    await q.query('ALTER TABLE solicitudes DROP CONSTRAINT solicitudes_tipo_ck');
    await q.query(`ALTER TABLE solicitudes ADD CONSTRAINT solicitudes_tipo_ck CHECK (tipo IN (${lista([...TIPOS_SOLICITUD, 'cierre_ajuste'])}))`);
    // `gasto_id` nulo ya lo exige `solicitudes_gasto_ck` (010); no se repite aquí para no atar este CHECK a la columna de otra migración.
    await q.query(`ALTER TABLE solicitudes ADD CONSTRAINT solicitudes_cierre_ck CHECK (
      (tipo <> 'cierre_ajuste' AND cierre_id IS NULL)
      OR (tipo = 'cierre_ajuste' AND cierre_id IS NOT NULL AND monto_centavos IS NOT NULL AND ticket_id IS NULL AND tag_id IS NULL))`);
    await q.query("CREATE UNIQUE INDEX solicitudes_cierre_pendiente_uq ON solicitudes (cierre_id) WHERE tipo = 'cierre_ajuste' AND estado = 'pendiente'");
  }

  public async down(q: QueryRunner): Promise<void> {
    // Con FORCE el dueño tampoco ve filas (no tiene política): se quita FORCE para que la comprobación vea los cierres reales.
    await q.query('ALTER TABLE cierres_caja NO FORCE ROW LEVEL SECURITY');
    await q.query("DO $$ BEGIN IF EXISTS (SELECT 1 FROM cierres_caja) THEN RAISE EXCEPTION 'Hay cierres de caja: no se revierte la migración de cierres' USING ERRCODE = '55000'; END IF; END $$");
    await q.query('DROP INDEX solicitudes_cierre_pendiente_uq');
    await q.query('ALTER TABLE solicitudes DROP CONSTRAINT solicitudes_cierre_ck');
    await q.query('ALTER TABLE solicitudes DROP CONSTRAINT solicitudes_tipo_ck');
    await q.query(`ALTER TABLE solicitudes ADD CONSTRAINT solicitudes_tipo_ck CHECK (tipo IN (${lista(TIPOS_SOLICITUD)}))`);
    await q.query('ALTER TABLE solicitudes DROP CONSTRAINT solicitudes_cierre_id_fk');
    await q.query('ALTER TABLE solicitudes DROP COLUMN cierre_id');
    await q.query('DROP INDEX tickets_creado');
    // Las políticas, CHECKs y GRANT se van con la tabla.
    await q.query('DROP TABLE cierres_caja');
  }
}

/** Los tipos vigentes de `solicitudes_tipo_ck` tras `1797275300000-gastos`. */
const TIPOS_SOLICITUD = ['anulacion', 'descuento_libre', 'activacion_reposicion', 'gasto_cancelacion'];
const lista = (xs: string[]): string => xs.map((x) => `'${x}'`).join(', ');
