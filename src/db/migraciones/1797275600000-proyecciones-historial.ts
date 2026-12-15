import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Histórico de proyecciones de ingresos (spec 014, R-9; D-13, D-14). Escrita a mano (`migracion:crear`):
 * - Tabla `proyecciones_historial`: una fila por corrida × privada × mes objetivo (M, M+1, M+2) con lo necesario para
 *   calibrar contra lo cobrado y reimprimir el PDF (X/Y/Z, probable y rango en centavos; confianza en décimas 0..1000) y los
 *   jsonb `conteos`, `mezcla` y `parametros` (versionado), y `omitidas` (DV-7: las privadas que una corrida "Todas" dejó fuera por no
 *   tener tarifa vigente, `{ privadaId, nombre, motivo }`, igual en cada fila de la corrida). No guarda la matriz (R-9). CHECKs: montos ≥ 0,
 *   probable ≤ z ≤ x y el rango (D-16/D-21: rango_min ≥ Y, rango_max − Y ≤ Z); Y solo en M (horizonte 1).
 * - RLS `ENABLE` + `FORCE`, política `aislamiento`, las 4 `residente_*` AS RESTRICTIVE y `GRANT` solo `SELECT, INSERT`: una
 *   corrida no se edita ni se borra.
 * - Sin índices nuevos en tablas existentes (D-14).
 * `down` es simétrico: el histórico se pierde (solo sirve para calibrar; no es contable).
 */
export class ProyeccionesHistorial1797275600000 implements MigrationInterface {
  name = 'ProyeccionesHistorial1797275600000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE TABLE proyecciones_historial (
      creado_en timestamptz NOT NULL DEFAULT now(), creado_por uuid, actualizado_en timestamptz NOT NULL DEFAULT now(), actualizado_por uuid,
      id uuid NOT NULL DEFAULT gen_random_uuid(), empresa_id uuid NOT NULL, privada_id uuid NOT NULL,
      corrida_id uuid NOT NULL, fecha_corrida date NOT NULL, mes_objetivo date NOT NULL, horizonte smallint NOT NULL,
      x_centavos bigint NOT NULL, y_centavos bigint, z_centavos bigint NOT NULL, probable_centavos bigint NOT NULL,
      rango_min_centavos bigint NOT NULL, rango_max_centavos bigint NOT NULL, confianza_decimas smallint NOT NULL,
      conteos jsonb NOT NULL, mezcla jsonb NOT NULL, parametros jsonb NOT NULL, omitidas jsonb NOT NULL DEFAULT '[]',
      CONSTRAINT proyecciones_historial_pk PRIMARY KEY (id),
      CONSTRAINT proyecciones_historial_uq UNIQUE (corrida_id, privada_id, mes_objetivo),
      CONSTRAINT proyecciones_historial_privada_fk FOREIGN KEY (empresa_id, privada_id) REFERENCES privadas (empresa_id, id),
      CONSTRAINT proyecciones_historial_mes_ck CHECK (mes_objetivo = date_trunc('month', mes_objetivo)),
      CONSTRAINT proyecciones_historial_horizonte_ck CHECK (horizonte BETWEEN 1 AND 3 AND ((horizonte = 1) = (y_centavos IS NOT NULL))),
      CONSTRAINT proyecciones_historial_montos_ck CHECK (x_centavos >= 0 AND z_centavos >= 0 AND probable_centavos >= 0 AND coalesce(y_centavos, 0) >= 0
        AND probable_centavos <= z_centavos AND z_centavos <= x_centavos),
      CONSTRAINT proyecciones_historial_rango_ck CHECK (rango_min_centavos >= coalesce(y_centavos, 0) AND rango_min_centavos <= rango_max_centavos
        AND rango_max_centavos <= coalesce(y_centavos, 0) + z_centavos),
      CONSTRAINT proyecciones_historial_confianza_ck CHECK (confianza_decimas BETWEEN 0 AND 1000),
      CONSTRAINT proyecciones_historial_jsonb_ck CHECK (jsonb_typeof(conteos) = 'object' AND jsonb_typeof(mezcla) = 'object'
        AND jsonb_typeof(parametros) = 'object' AND (parametros ->> 'version') = '1' AND jsonb_typeof(omitidas) = 'array'))`);
    await q.query('CREATE INDEX proyecciones_historial_mes ON proyecciones_historial (privada_id, mes_objetivo, fecha_corrida DESC)');
    await q.query('CREATE INDEX proyecciones_historial_fecha ON proyecciones_historial (privada_id, fecha_corrida DESC)');

    await q.query('GRANT SELECT, INSERT ON proyecciones_historial TO keyloop_app');
    await q.query('ALTER TABLE proyecciones_historial ENABLE ROW LEVEL SECURITY');
    await q.query('ALTER TABLE proyecciones_historial FORCE ROW LEVEL SECURITY');
    const operativa = 'empresa_id = app_empresa() AND privada_id = ANY(app_privadas())';
    await q.query(`CREATE POLICY aislamiento ON proyecciones_historial TO keyloop_app USING (${operativa}) WITH CHECK (${operativa})`);
    // Igual que `1795733700000-residentes`: el residente no ve ni escribe proyecciones.
    const nada = 'NOT app_es_residente()';
    await q.query(`CREATE POLICY residente_select ON proyecciones_historial AS RESTRICTIVE FOR SELECT TO keyloop_app USING (${nada})`);
    await q.query(`CREATE POLICY residente_insert ON proyecciones_historial AS RESTRICTIVE FOR INSERT TO keyloop_app WITH CHECK (${nada})`);
    await q.query(`CREATE POLICY residente_update ON proyecciones_historial AS RESTRICTIVE FOR UPDATE TO keyloop_app USING (${nada}) WITH CHECK (${nada})`);
    await q.query(`CREATE POLICY residente_delete ON proyecciones_historial AS RESTRICTIVE FOR DELETE TO keyloop_app USING (${nada})`);
  }

  public async down(q: QueryRunner): Promise<void> {
    // Las políticas, índices, CHECKs y el GRANT se van con la tabla.
    await q.query('DROP TABLE proyecciones_historial');
  }
}
