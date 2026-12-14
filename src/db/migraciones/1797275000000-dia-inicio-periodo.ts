import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Día de inicio del periodo de cobro (spec 007, R-1, R-4): `privadas.dia_inicio_periodo` (1 a 28, 1 por omisión: toda
 * privada existente queda igual), `tickets.dia_inicio_periodo` (el día con que se cobró, congelado para que la
 * reimpresión del PDF no cambie si la privada cambia su día; los tickets existentes se cobraron con día 1),
 * `copiar_configuracion` copia el de la privada y la sobrecarga `estado_cobranza` de 6 argumentos evalúa la regla
 * calendario con `hoy - dia` (replica `desfaseVencimiento` de `core/estado-cobranza.ts`; spec 007, D-7/D-8: el periodo acaba
 * el día D del mes siguiente, inclusive, también con día 1). La de 5 argumentos no se toca: es el oráculo de la equivalencia.
 * No toca `tags.pagado_hasta` ni los datos de los tickets. `down` quita la sobrecarga y la columna y restaura la función de
 * `1795734400000-ticket-innovaccess`.
 */
export class DiaInicioPeriodo1797275000000 implements MigrationInterface {
  name = 'DiaInicioPeriodo1797275000000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query('ALTER TABLE "privadas" ADD "dia_inicio_periodo" integer NOT NULL DEFAULT 1');
    await q.query('ALTER TABLE "privadas" ADD CONSTRAINT "privadas_dia_inicio_periodo_ck" CHECK ("dia_inicio_periodo" BETWEEN 1 AND 28)');
    await q.query('ALTER TABLE "tickets" ADD "dia_inicio_periodo" integer NOT NULL DEFAULT 1');
    await q.query('ALTER TABLE "tickets" ADD CONSTRAINT "tickets_dia_inicio_periodo_ck" CHECK ("dia_inicio_periodo" BETWEEN 1 AND 28)');
    // Mismo desfase que core/estado-cobranza.ts#desfaseVencimiento: si cambia uno, cambia el otro (AC-2 lo detecta).
    await q.query(`
      CREATE FUNCTION estado_cobranza(pagado_hasta date, sin_cobro boolean, hoy date, gracia integer, aviso integer, dia integer)
      RETURNS text LANGUAGE sql IMMUTABLE AS $$
        SELECT estado_cobranza(pagado_hasta, sin_cobro, hoy - dia, gracia, aviso)
      $$`);
    await q.query('GRANT EXECUTE ON FUNCTION estado_cobranza(date, boolean, date, integer, integer, integer) TO keyloop_app');
    await q.query(copiarConfiguracion(true));
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(copiarConfiguracion(false));
    await q.query('DROP FUNCTION estado_cobranza(date, boolean, date, integer, integer, integer)');
    await q.query('ALTER TABLE "tickets" DROP CONSTRAINT "tickets_dia_inicio_periodo_ck"');
    await q.query('ALTER TABLE "tickets" DROP COLUMN "dia_inicio_periodo"');
    await q.query('ALTER TABLE "privadas" DROP CONSTRAINT "privadas_dia_inicio_periodo_ck"');
    await q.query('ALTER TABLE "privadas" DROP COLUMN "dia_inicio_periodo"');
  }
}

/** `copiar_configuracion` de `1795734400000-ticket-innovaccess`, con o sin la copia del día de inicio del periodo. */
function copiarConfiguracion(conDia: boolean): string {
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
          tope_vigencia_escolar_meses = o.tope_vigencia_escolar_meses,${conDia ? ' dia_inicio_periodo = o.dia_inicio_periodo,' : ''}
          modalidad_cobro = o.modalidad_cobro, zona_horaria = o.zona_horaria, meses_gracia = o.meses_gracia,
          dias_aviso = o.dias_aviso, formato_ticket = o.formato_ticket, texto_agradecimiento = o.texto_agradecimiento,
          texto_publicitario = o.texto_publicitario, telefono_emergencia = o.telefono_emergencia, categorias_carga = o.categorias_carga, actualizado_en = now()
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
      END $$`;
}
