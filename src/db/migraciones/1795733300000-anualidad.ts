import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * T-6 (cambio de anualidad, 2026-11-26): la anualidad cobra 12 meses por omisión y desaparece la regla de
 * "sin promoción con tarjeta" (`tarifas.anualidad_tarjeta_sin_promo` y `tickets.sin_promocion`).
 * `anualidad_meses_cobrados` sigue siendo configurable (1 a 12). Las columnas salen de `migration:generate`;
 * `copiar_configuracion` se recrea sin la columna que se quitó.
 */
export class Anualidad1795733300000 implements MigrationInterface {
  name = 'Anualidad1795733300000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query('ALTER TABLE "tarifas" DROP COLUMN "anualidad_tarjeta_sin_promo"');
    await q.query('ALTER TABLE "tarifas" ALTER COLUMN "anualidad_meses_cobrados" SET DEFAULT 12');
    await q.query('ALTER TABLE "tickets" DROP COLUMN "sin_promocion"');
    await q.query(`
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
          tope_vigencia_escolar_meses = o.tope_vigencia_escolar_meses,
          modalidad_cobro = o.modalidad_cobro, zona_horaria = o.zona_horaria, meses_gracia = o.meses_gracia,
          dias_aviso = o.dias_aviso, formato_ticket = o.formato_ticket, texto_agradecimiento = o.texto_agradecimiento,
          texto_publicitario = o.texto_publicitario, categorias_carga = o.categorias_carga, actualizado_en = now()
        FROM privadas o WHERE o.id = origen AND d.id = destino;
        INSERT INTO tarifas (empresa_id, privada_id, vigente_desde, mensual_residente, mensual_proveedor,
            mensual_personal_especial, ciclo_escolar, nuevo_tag, reposicion, porta_tag, anualidad_meses_cobrados, iva_bp)
          SELECT empresa_id, destino, vigente_desde, mensual_residente, mensual_proveedor, mensual_personal_especial,
            ciclo_escolar, nuevo_tag, reposicion, porta_tag, anualidad_meses_cobrados, iva_bp
          FROM tarifas WHERE privada_id = origen AND vigente_desde <= current_date
          ORDER BY vigente_desde DESC LIMIT 1;
        INSERT INTO ciclos_escolares (empresa_id, privada_id, nombre, inicio, fin)
          SELECT empresa_id, destino, nombre, inicio, fin FROM ciclos_escolares WHERE privada_id = origen;
        INSERT INTO descuentos (empresa_id, privada_id, nombre, tipo, valor, aplica_a, activo)
          SELECT empresa_id, destino, nombre, tipo, valor, aplica_a, activo FROM descuentos WHERE privada_id = origen;
      END $$`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query('ALTER TABLE "tickets" ADD "sin_promocion" boolean NOT NULL DEFAULT false');
    await q.query('ALTER TABLE "tarifas" ALTER COLUMN "anualidad_meses_cobrados" SET DEFAULT 11');
    await q.query('ALTER TABLE "tarifas" ADD "anualidad_tarjeta_sin_promo" boolean NOT NULL DEFAULT true');
  }
}
