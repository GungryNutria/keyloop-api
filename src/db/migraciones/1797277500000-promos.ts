import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Spec 024 (promos; T-0 y Q1-Q8 del Chief, 2026-12-21). Escrita a mano (`migracion:crear`):
 * - Tabla `promos`: una fila por privada y tipo (`UNIQUE (privada_id, tipo)`); por ahora solo `mes_regalo`. Switch `activa` y fechas
 *   opcionales `inicio`/`fin` (los dos bordes cuentan; nula = sin límite; `inicio <= fin`). Sin fila = la promo está apagada.
 *   RLS `ENABLE` + `FORCE` con el patrón de gastos (`aislamiento` por empresa y privada y las 4 `residente_*` AS RESTRICTIVE);
 *   `GRANT` sin `DELETE`: la promo se apaga, nunca se borra.
 * - Datos (Q1, Q2): las privadas cuya tarifa vigente (la última con `vigente_desde` <= hoy en su zona) cobra menos de 12 meses en la
 *   anualidad quedan con la promo activa y sin fechas, con su entrada `promo/activar` de autor `migracion` en la bitácora (`antes`
 *   lleva los meses que cobraba: las de 10 o menos se listan con `antes->>'anualidadMesesCobrados'`).
 * - `tarifas.anualidad_meses_cobrados` se borra: la anualidad cobra siempre 12, salvo la promo (`core/promos.ts`).
 * - El `DROP COLUMN` borra en silencio `tarifas_montos_ck` (mencionaba la columna): se vuelve a crear sin ella.
 * - `copiar_configuracion` (versión de `1797275700000-dias-para-pagar`) se vuelve a crear sin la columna: plpgsql no registra la
 *   dependencia y fallaría al ejecutarse. No copia la promo (Q6): una privada nueva arranca con la promo apagada.
 * `down`: vuelve a poner la columna con 12, y 11 en las tarifas de las privadas con la promo activa; el CHECK y la función anteriores;
 * y borra `promos`. La bitácora es de solo inserción: sus entradas `promo` se quedan.
 * Como en `fin-sacado`, el dueño lee y escribe sin FORCE (no tiene política) y lo restituye al final.
 */
const MOTIVO = 'La anualidad cobra 12 meses; el mes de regalo pasa a ser una promo (spec 024)';

/** `tarifas_montos_ck` de `1795716400000-restricciones`, sin la columna borrada. */
const MONTOS = 'mensual_residente >= 0 AND mensual_proveedor >= 0 AND mensual_personal_especial >= 0 AND ciclo_escolar >= 0 AND nuevo_tag >= 0 AND reposicion >= 0 AND porta_tag >= 0 AND iva_bp >= 0';

export class Promos1797277500000 implements MigrationInterface {
  name = 'Promos1797277500000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE TABLE promos (
      creado_en timestamptz NOT NULL DEFAULT now(), creado_por uuid, actualizado_en timestamptz NOT NULL DEFAULT now(), actualizado_por uuid,
      id uuid NOT NULL DEFAULT gen_random_uuid(), empresa_id uuid NOT NULL, privada_id uuid NOT NULL,
      tipo text NOT NULL, activa boolean NOT NULL DEFAULT false, inicio date, fin date,
      CONSTRAINT promos_pk PRIMARY KEY (id),
      CONSTRAINT promos_privada_tipo_uq UNIQUE (privada_id, tipo),
      CONSTRAINT promos_privada_fk FOREIGN KEY (empresa_id, privada_id) REFERENCES privadas (empresa_id, id),
      CONSTRAINT promos_tipo_ck CHECK (tipo IN ('mes_regalo')),
      CONSTRAINT promos_fechas_ck CHECK (inicio IS NULL OR fin IS NULL OR inicio <= fin))`);
    await q.query('GRANT SELECT, INSERT, UPDATE ON promos TO keyloop_app');
    await q.query('ALTER TABLE promos ENABLE ROW LEVEL SECURITY');
    const operativa = 'empresa_id = app_empresa() AND privada_id = ANY(app_privadas())';
    await q.query(`CREATE POLICY aislamiento ON promos TO keyloop_app USING (${operativa}) WITH CHECK (${operativa})`);
    // Igual que `1795733700000-residentes` y gastos: el residente no ve ni escribe promos.
    const nada = 'NOT app_es_residente()';
    await q.query(`CREATE POLICY residente_select ON promos AS RESTRICTIVE FOR SELECT TO keyloop_app USING (${nada})`);
    await q.query(`CREATE POLICY residente_insert ON promos AS RESTRICTIVE FOR INSERT TO keyloop_app WITH CHECK (${nada})`);
    await q.query(`CREATE POLICY residente_update ON promos AS RESTRICTIVE FOR UPDATE TO keyloop_app USING (${nada}) WITH CHECK (${nada})`);
    await q.query(`CREATE POLICY residente_delete ON promos AS RESTRICTIVE FOR DELETE TO keyloop_app USING (${nada})`);

    // Q1/Q2: la promo activa donde la tarifa vigente cobra menos de 12. FORCE de `promos` va después: el dueño escribe sin política.
    for (const t of ['privadas', 'tarifas', 'bitacora']) await q.query(`ALTER TABLE ${t} NO FORCE ROW LEVEL SECURITY`);
    await q.query(
      `WITH vigentes AS (
         SELECT DISTINCT ON (t.privada_id) t.empresa_id, t.privada_id, t.anualidad_meses_cobrados AS meses
         FROM tarifas t JOIN privadas p ON p.id = t.privada_id
         WHERE t.vigente_desde <= (now() AT TIME ZONE p.zona_horaria)::date
         ORDER BY t.privada_id, t.vigente_desde DESC
       ), nuevas AS (
         INSERT INTO promos (empresa_id, privada_id, tipo, activa)
         SELECT v.empresa_id, v.privada_id, 'mes_regalo', true FROM vigentes v WHERE v.meses < 12
         ON CONFLICT (privada_id, tipo) DO NOTHING
         RETURNING id, empresa_id, privada_id
       )
       INSERT INTO bitacora (empresa_id, privada_id, usuario_id, autor_sistema, entidad, entidad_id, accion, antes, despues, motivo)
       SELECT n.empresa_id, n.privada_id, NULL, 'migracion', 'promo', n.id::text, 'activar',
         jsonb_build_object('tipo', 'mes_regalo', 'anualidadMesesCobrados', v.meses),
         jsonb_build_object('tipo', 'mes_regalo', 'activa', true, 'inicio', NULL, 'fin', NULL), $1
       FROM nuevas n JOIN vigentes v ON v.privada_id = n.privada_id ORDER BY n.privada_id`,
      [MOTIVO],
    );
    for (const t of ['privadas', 'tarifas', 'bitacora', 'promos']) await q.query(`ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`);

    await q.query('ALTER TABLE tarifas DROP COLUMN anualidad_meses_cobrados');
    // El DROP COLUMN se llevó `tarifas_montos_ck` completo (no solo la parte de la columna).
    await q.query('ALTER TABLE tarifas DROP CONSTRAINT IF EXISTS tarifas_montos_ck');
    await q.query(`ALTER TABLE tarifas ADD CONSTRAINT tarifas_montos_ck CHECK (${MONTOS})`);
    await q.query(copiarConfiguracion(false));
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query('ALTER TABLE tarifas ADD COLUMN anualidad_meses_cobrados integer NOT NULL DEFAULT 12');
    await q.query(copiarConfiguracion(true));
    for (const t of ['tarifas', 'promos']) await q.query(`ALTER TABLE ${t} NO FORCE ROW LEVEL SECURITY`);
    await q.query(
      `UPDATE tarifas t SET anualidad_meses_cobrados = 11
       FROM promos p WHERE p.privada_id = t.privada_id AND p.tipo = 'mes_regalo' AND p.activa`,
    );
    await q.query('ALTER TABLE tarifas FORCE ROW LEVEL SECURITY');
    await q.query('ALTER TABLE tarifas DROP CONSTRAINT IF EXISTS tarifas_montos_ck');
    await q.query(`ALTER TABLE tarifas ADD CONSTRAINT tarifas_montos_ck CHECK (${MONTOS} AND anualidad_meses_cobrados BETWEEN 1 AND 12)`);
    // Las políticas y el GRANT se van con la tabla.
    await q.query('DROP TABLE promos');
  }
}

/** `copiar_configuracion` de `1797275700000-dias-para-pagar`, con o sin `tarifas.anualidad_meses_cobrados`. Nunca copia la promo (Q6). */
function copiarConfiguracion(conAnualidad: boolean): string {
  const amc = conAnualidad ? ' anualidad_meses_cobrados,' : '';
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
          tope_vigencia_escolar_meses = o.tope_vigencia_escolar_meses, dia_inicio_periodo = o.dia_inicio_periodo, dias_para_pagar = o.dias_para_pagar,
          modalidad_cobro = o.modalidad_cobro, zona_horaria = o.zona_horaria, meses_gracia = o.meses_gracia,
          dias_aviso = o.dias_aviso, formato_ticket = o.formato_ticket, texto_agradecimiento = o.texto_agradecimiento,
          texto_publicitario = o.texto_publicitario, telefono_emergencia = o.telefono_emergencia, categorias_carga = o.categorias_carga, actualizado_en = now()
        FROM privadas o WHERE o.id = origen AND d.id = destino;
        INSERT INTO tarifas (empresa_id, privada_id, vigente_desde, mensual_residente, mensual_proveedor,
            mensual_personal_especial, ciclo_escolar, nuevo_tag, reposicion, porta_tag,${amc} iva_bp, mensual_unidad)
          SELECT empresa_id, destino, vigente_desde, mensual_residente, mensual_proveedor, mensual_personal_especial,
            ciclo_escolar, nuevo_tag, reposicion, porta_tag,${amc} iva_bp, mensual_unidad
          FROM tarifas WHERE privada_id = origen AND vigente_desde <= current_date
          ORDER BY vigente_desde DESC LIMIT 1;
        INSERT INTO ciclos_escolares (empresa_id, privada_id, nombre, inicio, fin)
          SELECT empresa_id, destino, nombre, inicio, fin FROM ciclos_escolares WHERE privada_id = origen;
        INSERT INTO descuentos (empresa_id, privada_id, nombre, tipo, valor, aplica_a, activo)
          SELECT empresa_id, destino, nombre, tipo, valor, aplica_a, activo FROM descuentos WHERE privada_id = origen;
      END $$`;
}
