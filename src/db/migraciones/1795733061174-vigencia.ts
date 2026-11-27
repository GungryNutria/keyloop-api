import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * T-46 (REQ-96): `ticket_renglones.vigente_hasta` (la fecha que elige el cajero en un renglón de ciclo escolar) y
 * `privadas.tope_vigencia_escolar_meses` (tope en meses de esa fecha, 12 por omisión). Las columnas salen de
 * `migration:generate`; el CHECK y la copia del tope en `copiar_configuracion` van a mano.
 */
export class Vigencia1795733061174 implements MigrationInterface {
  name = 'Vigencia1795733061174';

  public async up(q: QueryRunner): Promise<void> {
    await q.query('ALTER TABLE "ticket_renglones" ADD "vigente_hasta" date');
    await q.query('ALTER TABLE "privadas" ADD "tope_vigencia_escolar_meses" integer NOT NULL DEFAULT 12');
    await q.query('ALTER TABLE privadas ADD CONSTRAINT privadas_tope_vigencia_ck CHECK (tope_vigencia_escolar_meses BETWEEN 1 AND 24)');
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
            mensual_personal_especial, ciclo_escolar, nuevo_tag, reposicion, porta_tag, anualidad_meses_cobrados,
            anualidad_tarjeta_sin_promo, iva_bp)
          SELECT empresa_id, destino, vigente_desde, mensual_residente, mensual_proveedor, mensual_personal_especial,
            ciclo_escolar, nuevo_tag, reposicion, porta_tag, anualidad_meses_cobrados, anualidad_tarjeta_sin_promo, iva_bp
          FROM tarifas WHERE privada_id = origen AND vigente_desde <= current_date
          ORDER BY vigente_desde DESC LIMIT 1;
        INSERT INTO ciclos_escolares (empresa_id, privada_id, nombre, inicio, fin)
          SELECT empresa_id, destino, nombre, inicio, fin FROM ciclos_escolares WHERE privada_id = origen;
        INSERT INTO descuentos (empresa_id, privada_id, nombre, tipo, valor, aplica_a, activo)
          SELECT empresa_id, destino, nombre, tipo, valor, aplica_a, activo FROM descuentos WHERE privada_id = origen;
      END $$`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query('ALTER TABLE privadas DROP CONSTRAINT IF EXISTS privadas_tope_vigencia_ck');
    await q.query('ALTER TABLE "privadas" DROP COLUMN "tope_vigencia_escolar_meses"');
    await q.query('ALTER TABLE "ticket_renglones" DROP COLUMN "vigente_hasta"');
  }
}
