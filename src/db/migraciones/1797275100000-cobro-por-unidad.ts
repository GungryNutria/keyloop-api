import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Cobro por casa (spec 008, R-1 a R-4). Escrita a mano (`migracion:crear`):
 * - `privadas_modalidad_ck` acepta `por_tag` y `por_unidad`; toda privada existente queda en `por_tag`.
 * - `unidades.pagado_hasta` (día 1, nulo): fuente de verdad de lo pagado por la casa; nace nulo (sin tocar `tags.pagado_hasta`).
 * - `tarifas.mensual_unidad` (centavos, 0 por omisión, ≥ 0): la cuota mensual por casa, versionada con la tarifa.
 * - Renglón `cuota_unidad`: lleva `unidad_id` y nunca `tag_id`.
 * - `copiar_configuracion` copia `mensual_unidad`.
 * `down` es simétrico: falla si ya hay privadas por casa o renglones `cuota_unidad` (no borra datos de cobro en silencio).
 */
export class CobroPorUnidad1797275100000 implements MigrationInterface {
  name = 'CobroPorUnidad1797275100000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query('ALTER TABLE "privadas" DROP CONSTRAINT "privadas_modalidad_ck"');
    await q.query("ALTER TABLE \"privadas\" ADD CONSTRAINT \"privadas_modalidad_ck\" CHECK (modalidad_cobro IN ('por_tag', 'por_unidad'))");
    await q.query('ALTER TABLE "unidades" ADD "pagado_hasta" date');
    await q.query('ALTER TABLE "unidades" ADD CONSTRAINT "unidades_mes_pagado_ck" CHECK (extract(day FROM pagado_hasta) = 1)');
    await q.query('ALTER TABLE "tarifas" ADD "mensual_unidad" bigint NOT NULL DEFAULT 0');
    await q.query('ALTER TABLE "tarifas" ADD CONSTRAINT "tarifas_mensual_unidad_ck" CHECK (mensual_unidad >= 0)');
    await q.query('ALTER TABLE "ticket_renglones" DROP CONSTRAINT "ticket_renglones_tipo_ck"');
    await q.query(`ALTER TABLE "ticket_renglones" ADD CONSTRAINT "ticket_renglones_tipo_ck" CHECK (tipo IN (${lista([...TIPOS_RENGLON, 'cuota_unidad'])}))`);
    await q.query("ALTER TABLE \"ticket_renglones\" ADD CONSTRAINT \"ticket_renglones_cuota_unidad_ck\" CHECK (tipo <> 'cuota_unidad' OR (unidad_id IS NOT NULL AND tag_id IS NULL))");
    // La anulación busca tickets posteriores de la misma casa (R-6).
    await q.query('CREATE INDEX "renglones_unidad_hasta" ON "ticket_renglones" (privada_id, unidad_id, hasta_mes) WHERE unidad_id IS NOT NULL');
    await q.query(copiarConfiguracion(true));
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(copiarConfiguracion(false));
    await q.query('DROP INDEX "renglones_unidad_hasta"');
    await q.query('ALTER TABLE "ticket_renglones" DROP CONSTRAINT "ticket_renglones_cuota_unidad_ck"');
    await q.query('ALTER TABLE "ticket_renglones" DROP CONSTRAINT "ticket_renglones_tipo_ck"');
    await q.query(`ALTER TABLE "ticket_renglones" ADD CONSTRAINT "ticket_renglones_tipo_ck" CHECK (tipo IN (${lista(TIPOS_RENGLON)}))`);
    await q.query('ALTER TABLE "tarifas" DROP CONSTRAINT "tarifas_mensual_unidad_ck"');
    await q.query('ALTER TABLE "tarifas" DROP COLUMN "mensual_unidad"');
    await q.query('ALTER TABLE "unidades" DROP CONSTRAINT "unidades_mes_pagado_ck"');
    await q.query('ALTER TABLE "unidades" DROP COLUMN "pagado_hasta"');
    await q.query('ALTER TABLE "privadas" DROP CONSTRAINT "privadas_modalidad_ck"');
    await q.query("ALTER TABLE \"privadas\" ADD CONSTRAINT \"privadas_modalidad_ck\" CHECK (modalidad_cobro = 'por_tag')");
  }
}

/** Los tipos de renglón de `1795716400000-restricciones` (`ticket_renglones_tipo_ck`). */
const TIPOS_RENGLON = ['mensual', 'anual', 'ciclo', 'nuevo_tag', 'reposicion', 'porta_tag'];
const lista = (xs: string[]): string => xs.map((x) => `'${x}'`).join(', ');

/** `copiar_configuracion` de `1797275000000-dia-inicio-periodo`, con o sin la copia de `mensual_unidad`. */
function copiarConfiguracion(conCuota: boolean): string {
  const cuota = conCuota ? ', mensual_unidad' : '';
  return `
      CREATE OR REPLACE FUNCTION copiar_configuracion(origen uuid, destino uuid) RETURNS void LANGUAGE plpgsql AS $$
      BEGIN
        IF origen = destino THEN
          RAISE EXCEPTION 'El origen y el destino deben ser privadas distintas' USING ERRCODE = '22023';
        END IF;
        IF (SELECT count(*) FROM privadas WHERE id IN (origen, destino)) <> 2
           OR (SELECT count(DISTINCT empresa_id) FROM privadas WHERE id IN (origen, destino)) <> 1 THEN
          RAISE EXCEPTION 'Las dos privadas deben existir y ser de la misma empresa' USING ERRCODE = '22023';
        END IF;
        UPDATE privadas d SET
          metodos_pago_activos = o.metodos_pago_activos, metodo_pago_omision = o.metodo_pago_omision,
          tope_vigencia_escolar_meses = o.tope_vigencia_escolar_meses, dia_inicio_periodo = o.dia_inicio_periodo,
          modalidad_cobro = o.modalidad_cobro, zona_horaria = o.zona_horaria, meses_gracia = o.meses_gracia,
          dias_aviso = o.dias_aviso, formato_ticket = o.formato_ticket, texto_agradecimiento = o.texto_agradecimiento,
          texto_publicitario = o.texto_publicitario, telefono_emergencia = o.telefono_emergencia, categorias_carga = o.categorias_carga, actualizado_en = now()
        FROM privadas o WHERE o.id = origen AND d.id = destino;
        INSERT INTO tarifas (empresa_id, privada_id, vigente_desde, mensual_residente, mensual_proveedor,
            mensual_personal_especial, ciclo_escolar, nuevo_tag, reposicion, porta_tag, anualidad_meses_cobrados, iva_bp${cuota})
          SELECT empresa_id, destino, vigente_desde, mensual_residente, mensual_proveedor, mensual_personal_especial,
            ciclo_escolar, nuevo_tag, reposicion, porta_tag, anualidad_meses_cobrados, iva_bp${cuota}
          FROM tarifas WHERE privada_id = origen AND vigente_desde <= current_date
          ORDER BY vigente_desde DESC LIMIT 1;
        INSERT INTO ciclos_escolares (empresa_id, privada_id, nombre, inicio, fin)
          SELECT empresa_id, destino, nombre, inicio, fin FROM ciclos_escolares WHERE privada_id = origen;
        INSERT INTO descuentos (empresa_id, privada_id, nombre, tipo, valor, aplica_a, activo)
          SELECT empresa_id, destino, nombre, tipo, valor, aplica_a, activo FROM descuentos WHERE privada_id = origen;
      END $$`;
}
