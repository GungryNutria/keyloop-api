import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Historial de pagos de residentes importado del Excel (spec 015, R-3; D-1, D-2, D-3). Escrita a mano (`migracion:crear`):
 * - Tabla `historial_pagos_importado`: cuántos meses pagó un TAG en un mes (`mes` = día 1, desde marzo 2022), de 0 a 120
 *   (H-2: el arrastre previo a 2022 llega a 60), con la importación que lo escribió. Solo conteos: sin dinero ni datos personales.
 *   Una fila por (privada, TAG, mes). FK al TAG sin ON DELETE (un TAG no se borra; se da de baja).
 * - RLS `ENABLE` + `FORCE`, política `aislamiento` por empresa y privada, las 4 `residente_*` AS RESTRICTIVE y `GRANT` sin
 *   `DELETE` (D-2): reimportar reemplaza por TAG × rango del archivo y la celda retirada queda en 0. Todo lector filtra `> 0`
 *   o usa `pagosPorPeriodo` (`modulos/importacion/historial-pagos.ts`).
 * No toca `tags`, `tickets` ni `ticket_renglones`. `down` es simétrico: el historial es derivado y se vuelve a importar.
 */
export class HistorialPagosImportado1797275500000 implements MigrationInterface {
  name = 'HistorialPagosImportado1797275500000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE TABLE historial_pagos_importado (
      creado_en timestamptz NOT NULL DEFAULT now(), creado_por uuid, actualizado_en timestamptz NOT NULL DEFAULT now(), actualizado_por uuid,
      id uuid NOT NULL DEFAULT gen_random_uuid(), empresa_id uuid NOT NULL, privada_id uuid NOT NULL,
      tag_id uuid NOT NULL, mes date NOT NULL, meses_pagados smallint NOT NULL, importacion_id uuid NOT NULL,
      CONSTRAINT historial_pagos_importado_pk PRIMARY KEY (id),
      CONSTRAINT historial_pagos_importado_privada_fk FOREIGN KEY (empresa_id, privada_id) REFERENCES privadas (empresa_id, id),
      CONSTRAINT historial_pagos_importado_tag_id_fk FOREIGN KEY (privada_id, tag_id) REFERENCES tags (privada_id, id),
      CONSTRAINT historial_pagos_importado_importacion_id_fk FOREIGN KEY (privada_id, importacion_id) REFERENCES importaciones (privada_id, id),
      CONSTRAINT historial_pagos_importado_meses_ck CHECK (meses_pagados BETWEEN 0 AND 120),
      CONSTRAINT historial_pagos_importado_mes_ck CHECK (mes = date_trunc('month', mes) AND mes >= DATE '2022-03-01'),
      CONSTRAINT historial_pagos_importado_uq UNIQUE (privada_id, tag_id, mes))`);

    await q.query('GRANT SELECT, INSERT, UPDATE ON historial_pagos_importado TO keyloop_app');
    await q.query('ALTER TABLE historial_pagos_importado ENABLE ROW LEVEL SECURITY');
    await q.query('ALTER TABLE historial_pagos_importado FORCE ROW LEVEL SECURITY');
    const operativa = 'empresa_id = app_empresa() AND privada_id = ANY(app_privadas())';
    await q.query(`CREATE POLICY aislamiento ON historial_pagos_importado TO keyloop_app USING (${operativa}) WITH CHECK (${operativa})`);
    // Igual que `1795733700000-residentes`: el residente no ve ni escribe el historial.
    const nada = 'NOT app_es_residente()';
    await q.query(`CREATE POLICY residente_select ON historial_pagos_importado AS RESTRICTIVE FOR SELECT TO keyloop_app USING (${nada})`);
    await q.query(`CREATE POLICY residente_insert ON historial_pagos_importado AS RESTRICTIVE FOR INSERT TO keyloop_app WITH CHECK (${nada})`);
    await q.query(`CREATE POLICY residente_update ON historial_pagos_importado AS RESTRICTIVE FOR UPDATE TO keyloop_app USING (${nada}) WITH CHECK (${nada})`);
    await q.query(`CREATE POLICY residente_delete ON historial_pagos_importado AS RESTRICTIVE FOR DELETE TO keyloop_app USING (${nada})`);
  }

  public async down(q: QueryRunner): Promise<void> {
    // Las políticas, la llave única y el GRANT se van con la tabla.
    await q.query('DROP TABLE historial_pagos_importado');
  }
}
