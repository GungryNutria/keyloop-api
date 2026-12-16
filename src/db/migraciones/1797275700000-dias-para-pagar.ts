import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Días para pagar (spec 017, S-1; T-0 D-1, D-2, D-12). Escrita a mano (`migracion:crear`):
 * - `privadas.dias_para_pagar` (N, 0 por omisión: ninguna privada cambia hasta configurarlo) con CHECK
 *   `dias_para_pagar >= 0 AND dia_inicio_periodo + dias_para_pagar <= 28` (el corte D + N cae en el mismo mes que el inicio).
 * - Sobrecarga `estado_cobranza` de 7 argumentos: la de 6, salvo que el paso a SUSPENDER se decide en el corte, hoy − N
 *   (replica `atrasoAlCorte`/`desfaseCorte` de `core/estado-cobranza.ts`; si es SUSPENDER hoy pero no lo era N días antes,
 *   el atraso al corte no supera la gracia ⇒ MOROSO). AVISAR no cambia. Las de 6 y 5 argumentos no se tocan: son los oráculos.
 * - `copiar_configuracion` (versión de `1797275100000-cobro-por-unidad`) copia también `dias_para_pagar`.
 * No toca datos. `down` es simétrico.
 */
export class DiasParaPagar1797275700000 implements MigrationInterface {
  name = 'DiasParaPagar1797275700000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query('ALTER TABLE "privadas" ADD "dias_para_pagar" integer NOT NULL DEFAULT 0');
    await q.query('ALTER TABLE "privadas" ADD CONSTRAINT "privadas_dias_para_pagar_ck" CHECK ("dias_para_pagar" >= 0 AND "dia_inicio_periodo" + "dias_para_pagar" <= 28)');
    // Mismo corte que core/estado-cobranza.ts#desfaseCorte: si cambia uno, cambia el otro (la equivalencia lo detecta).
    await q.query(`
      CREATE FUNCTION estado_cobranza(pagado_hasta date, sin_cobro boolean, hoy date, gracia integer, aviso integer, dia integer, dias_pagar integer)
      RETURNS text LANGUAGE sql IMMUTABLE AS $$
        SELECT CASE
          WHEN estado_cobranza(pagado_hasta, sin_cobro, hoy, gracia, aviso, dia) = 'SUSPENDER'
               AND estado_cobranza(pagado_hasta, sin_cobro, hoy - dias_pagar, gracia, aviso, dia) <> 'SUSPENDER' THEN 'MOROSO'
          ELSE estado_cobranza(pagado_hasta, sin_cobro, hoy, gracia, aviso, dia)
        END
      $$`);
    await q.query('GRANT EXECUTE ON FUNCTION estado_cobranza(date, boolean, date, integer, integer, integer, integer) TO keyloop_app');
    await q.query(copiarConfiguracion(true));
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(copiarConfiguracion(false));
    await q.query('DROP FUNCTION estado_cobranza(date, boolean, date, integer, integer, integer, integer)');
    await q.query('ALTER TABLE "privadas" DROP CONSTRAINT "privadas_dias_para_pagar_ck"');
    await q.query('ALTER TABLE "privadas" DROP COLUMN "dias_para_pagar"');
  }
}

/** `copiar_configuracion` de `1797275100000-cobro-por-unidad`, con o sin la copia de `dias_para_pagar`. */
function copiarConfiguracion(conDiasParaPagar: boolean): string {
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
          tope_vigencia_escolar_meses = o.tope_vigencia_escolar_meses, dia_inicio_periodo = o.dia_inicio_periodo,${conDiasParaPagar ? ' dias_para_pagar = o.dias_para_pagar,' : ''}
          modalidad_cobro = o.modalidad_cobro, zona_horaria = o.zona_horaria, meses_gracia = o.meses_gracia,
          dias_aviso = o.dias_aviso, formato_ticket = o.formato_ticket, texto_agradecimiento = o.texto_agradecimiento,
          texto_publicitario = o.texto_publicitario, telefono_emergencia = o.telefono_emergencia, categorias_carga = o.categorias_carga, actualizado_en = now()
        FROM privadas o WHERE o.id = origen AND d.id = destino;
        INSERT INTO tarifas (empresa_id, privada_id, vigente_desde, mensual_residente, mensual_proveedor,
            mensual_personal_especial, ciclo_escolar, nuevo_tag, reposicion, porta_tag, anualidad_meses_cobrados, iva_bp, mensual_unidad)
          SELECT empresa_id, destino, vigente_desde, mensual_residente, mensual_proveedor, mensual_personal_especial,
            ciclo_escolar, nuevo_tag, reposicion, porta_tag, anualidad_meses_cobrados, iva_bp, mensual_unidad
          FROM tarifas WHERE privada_id = origen AND vigente_desde <= current_date
          ORDER BY vigente_desde DESC LIMIT 1;
        INSERT INTO ciclos_escolares (empresa_id, privada_id, nombre, inicio, fin)
          SELECT empresa_id, destino, nombre, inicio, fin FROM ciclos_escolares WHERE privada_id = origen;
        INSERT INTO descuentos (empresa_id, privada_id, nombre, tipo, valor, aplica_a, activo)
          SELECT empresa_id, destino, nombre, tipo, valor, aplica_a, activo FROM descuentos WHERE privada_id = origen;
      END $$`;
}
