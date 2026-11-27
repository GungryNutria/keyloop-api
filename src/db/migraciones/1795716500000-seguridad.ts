import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Escrita a mano: rol de la app, Row Level Security (ADR 0002), bitácora de solo inserción y las funciones SQL
 * `estado_cobranza` y `copiar_configuracion`.
 *
 * El rol dueño (`keyloop_owner`) es quien corre las migraciones y es dueño de las tablas; este archivo asume
 * que ya existe y que no tiene BYPASSRLS. `keyloop_app` se crea sin contraseña y sin LOGIN si falta: quien
 * despliega le pone `ALTER ROLE keyloop_app LOGIN PASSWORD '...'`.
 */

/** Tablas operativas (con empresa_id y privada_id obligatorios). */
const OPERATIVAS = [
  'series_folio', 'calles', 'tarifas', 'ciclos_escolares', 'descuentos', 'unidades', 'titulares', 'vehiculos',
  'marbetes', 'marbete_asignaciones', 'tags', 'datos_fiscales', 'tickets', 'ticket_renglones', 'solicitudes',
  'turnos', 'solicitudes_factura', 'panel_personas', 'cargas_panel', 'carga_panel_tags', 'importaciones',
];

/** Configuración que el operador copia al crear una privada (REQ-120). */
const COPIABLES_OPERADOR = ['tarifas', 'ciclos_escolares', 'descuentos', 'series_folio'];

const PRIVADA_VISIBLE = 'empresa_id = app_empresa() AND (privada_id IS NULL OR privada_id = ANY(app_privadas()))';
const TODAS = [...OPERATIVAS, 'empresas', 'privadas', 'logos', 'usuarios', 'usuario_privadas', 'sesiones', 'intentos_acceso', 'bitacora'];

export class Seguridad1795716500000 implements MigrationInterface {
  name = 'Seguridad1795716500000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query("DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'keyloop_app') THEN CREATE ROLE keyloop_app NOLOGIN; END IF; END $$");
    await q.query('GRANT USAGE ON SCHEMA public TO keyloop_app');

    // Contexto de la transacción. NULLIF porque, tras un commit, un parámetro local queda como cadena vacía.
    await q.query("CREATE FUNCTION app_empresa() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('app.empresa_id', true), '')::uuid $$");
    await q.query("CREATE FUNCTION app_privadas() RETURNS uuid[] LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('app.privadas', true), '')::uuid[] $$");
    await q.query("CREATE FUNCTION app_es_operador() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT COALESCE(current_setting('app.rol', true) = 'operador', false) $$");

    // Grants: sin DELETE salvo donde la spec lo pide; la bitácora solo SELECT e INSERT.
    for (const t of TODAS.filter((x) => x !== 'intentos_acceso' && x !== 'bitacora')) {
      await q.query(`GRANT SELECT, INSERT, UPDATE ON ${t} TO keyloop_app`);
    }
    for (const t of ['sesiones', 'usuario_privadas', 'logos']) await q.query(`GRANT DELETE ON ${t} TO keyloop_app`);
    await q.query('GRANT SELECT, INSERT ON bitacora TO keyloop_app');
    await q.query('GRANT USAGE ON SEQUENCE bitacora_id_seq TO keyloop_app');

    for (const t of TODAS) {
      await q.query(`ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY`);
      await q.query(`ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`);
    }

    // Tablas operativas: la empresa y una de las privadas permitidas.
    const operativa = 'empresa_id = app_empresa() AND privada_id = ANY(app_privadas())';
    for (const t of OPERATIVAS) {
      await q.query(`CREATE POLICY aislamiento ON ${t} TO keyloop_app USING (${operativa}) WITH CHECK (${operativa})`);
    }
    // El operador solo escribe la configuración copiada al crear una privada; no tiene política en titulares, TAGs ni tickets.
    for (const t of COPIABLES_OPERADOR) {
      await q.query(`CREATE POLICY operador_lee ON ${t} FOR SELECT TO keyloop_app USING (app_es_operador())`);
      await q.query(`CREATE POLICY operador_crea ON ${t} FOR INSERT TO keyloop_app WITH CHECK (app_es_operador())`);
    }

    // Empresas y privadas.
    await q.query('CREATE POLICY aislamiento ON empresas TO keyloop_app USING (id = app_empresa()) WITH CHECK (id = app_empresa())');
    await q.query('CREATE POLICY operador_lee ON empresas FOR SELECT TO keyloop_app USING (app_es_operador())');
    await q.query('CREATE POLICY operador_crea ON empresas FOR INSERT TO keyloop_app WITH CHECK (app_es_operador())');
    await q.query(`CREATE POLICY aislamiento ON privadas TO keyloop_app USING (empresa_id = app_empresa() AND id = ANY(app_privadas())) WITH CHECK (empresa_id = app_empresa() AND id = ANY(app_privadas()))`);
    await q.query('CREATE POLICY operador_lee ON privadas FOR SELECT TO keyloop_app USING (app_es_operador())');
    await q.query('CREATE POLICY operador_crea ON privadas FOR INSERT TO keyloop_app WITH CHECK (app_es_operador())');
    await q.query('CREATE POLICY operador_edita ON privadas FOR UPDATE TO keyloop_app USING (app_es_operador()) WITH CHECK (app_es_operador())');

    // Tablas de empresa.
    await q.query('CREATE POLICY aislamiento ON usuarios TO keyloop_app USING (empresa_id = app_empresa()) WITH CHECK (empresa_id = app_empresa())');
    await q.query("CREATE POLICY operador_lee ON usuarios FOR SELECT TO keyloop_app USING (app_es_operador() AND rol IN ('operador','administrador'))");
    await q.query("CREATE POLICY operador_crea ON usuarios FOR INSERT TO keyloop_app WITH CHECK (app_es_operador() AND rol IN ('operador','administrador'))");
    for (const t of ['usuario_privadas', 'sesiones']) {
      await q.query(`CREATE POLICY aislamiento ON ${t} TO keyloop_app USING (empresa_id = app_empresa()) WITH CHECK (empresa_id = app_empresa())`);
    }
    await q.query(`CREATE POLICY aislamiento ON logos TO keyloop_app USING (${PRIVADA_VISIBLE}) WITH CHECK (${PRIVADA_VISIBLE})`);
    // intentos_acceso: sin política, así que la app no ve nada; se usa por funciones de acceso (T-5).

    // Bitácora: solo SELECT e INSERT, y un trigger que lanza error en UPDATE y DELETE (incluso para el dueño).
    await q.query(`CREATE POLICY lee ON bitacora FOR SELECT TO keyloop_app USING (${PRIVADA_VISIBLE})`);
    await q.query(`CREATE POLICY escribe ON bitacora FOR INSERT TO keyloop_app WITH CHECK (${PRIVADA_VISIBLE})`);
    await q.query("CREATE FUNCTION bitacora_solo_insercion() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'La bitácora es de solo inserción' USING ERRCODE = '42501'; END $$");
    await q.query('CREATE TRIGGER bitacora_solo_insercion BEFORE UPDATE OR DELETE ON bitacora FOR EACH ROW EXECUTE FUNCTION bitacora_solo_insercion()');

    // Estado de cobranza (misma regla que core/estado-cobranza.ts; la prueba de equivalencia lo obliga).
    await q.query(`
      CREATE FUNCTION estado_cobranza(pagado_hasta date, sin_cobro boolean, hoy date, gracia integer, aviso integer)
      RETURNS text LANGUAGE sql IMMUTABLE AS $$
        SELECT CASE
          WHEN sin_cobro THEN 'OK'
          WHEN pagado_hasta IS NULL THEN 'SIN_PAGO'
          WHEN hoy <= (date_trunc('month', pagado_hasta) + interval '1 month - 1 day')::date THEN
            CASE WHEN date_trunc('month', hoy) = date_trunc('month', pagado_hasta)
                   OR (date_trunc('month', pagado_hasta) + interval '1 month - 1 day')::date - hoy <= aviso
                 THEN 'AVISAR' ELSE 'OK' END
          WHEN (extract(year FROM hoy) * 12 + extract(month FROM hoy))
             - (extract(year FROM pagado_hasta) * 12 + extract(month FROM pagado_hasta)) <= gracia THEN 'MOROSO'
          ELSE 'SUSPENDER'
        END
      $$`);
    await q.query('GRANT EXECUTE ON FUNCTION estado_cobranza(date, boolean, date, integer, integer) TO keyloop_app');

    // Copia de configuración (REQ-120): misma empresa; no copia calles, unidades, titulares, TAGs, marbetes, tickets ni folios.
    await q.query(`
      CREATE FUNCTION copiar_configuracion(origen uuid, destino uuid) RETURNS void LANGUAGE plpgsql AS $$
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
    await q.query('REVOKE ALL ON FUNCTION copiar_configuracion(uuid, uuid) FROM PUBLIC');
    await q.query('GRANT EXECUTE ON FUNCTION copiar_configuracion(uuid, uuid) TO keyloop_app');
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query('DROP FUNCTION IF EXISTS copiar_configuracion(uuid, uuid)');
    await q.query('DROP FUNCTION IF EXISTS estado_cobranza(date, boolean, date, integer, integer)');
    await q.query('DROP TRIGGER IF EXISTS bitacora_solo_insercion ON bitacora');
    await q.query('DROP FUNCTION IF EXISTS bitacora_solo_insercion()');
    for (const t of TODAS) {
      await q.query(`DROP POLICY IF EXISTS aislamiento ON ${t}`);
      for (const p of ['operador_lee', 'operador_crea', 'operador_edita', 'lee', 'escribe']) {
        await q.query(`DROP POLICY IF EXISTS ${p} ON ${t}`);
      }
      await q.query(`ALTER TABLE ${t} NO FORCE ROW LEVEL SECURITY`);
      await q.query(`ALTER TABLE ${t} DISABLE ROW LEVEL SECURITY`);
      await q.query(`REVOKE ALL ON ${t} FROM keyloop_app`);
    }
    await q.query('DROP FUNCTION IF EXISTS app_es_operador()');
    await q.query('DROP FUNCTION IF EXISTS app_privadas()');
    await q.query('DROP FUNCTION IF EXISTS app_empresa()');
  }
}
