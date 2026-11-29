import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Escrita a mano: cuentas de residente (spec 002, ADR 0003).
 *
 * 1. Tablas globales (sin `empresa_id`: una cuenta cruza empresas) con RLS `ENABLE` + `FORCE` y política solo
 *    `TO keyloop_acceso`; `keyloop_app` no tiene grants: las toca únicamente por las funciones `residente_*`
 *    (SECURITY DEFINER, dueño `keyloop_acceso`, como las `acceso_*`).
 * 2. Rol de contexto `residente` (`app.rol`, `app.titular_id`, `app.cuenta_id`) con políticas `AS RESTRICTIVE`
 *    por comando en TODAS las tablas de `public`: se suman con AND a las de aislamiento de la 001, así que con
 *    ese rol la base solo deja ver al titular elegido, sus vehículos, TAGs, tickets y su unidad aunque el
 *    código olvide un filtro. Para los demás roles `app_es_residente()` es falso y nada cambia.
 * 3. `bitacora.cuenta_residente_id`: el autor puede ser una cuenta de residente (exactamente un autor).
 */

const NUEVAS = ['cuentas_residente', 'sesiones_residente', 'codigos_residente', 'limites_residente'];

/** Tablas de la 001 con RLS (TODAS de `1795716500000-seguridad`, incluida `intentos_acceso`). */
const DE_LA_001 = [
  'series_folio', 'calles', 'tarifas', 'ciclos_escolares', 'descuentos', 'unidades', 'titulares', 'vehiculos',
  'marbetes', 'marbete_asignaciones', 'tags', 'datos_fiscales', 'tickets', 'ticket_renglones', 'solicitudes',
  'turnos', 'solicitudes_factura', 'panel_personas', 'cargas_panel', 'carga_panel_tags', 'importaciones',
  'empresas', 'privadas', 'logos', 'usuarios', 'usuario_privadas', 'sesiones', 'intentos_acceso', 'bitacora',
];

const DE_TITULAR = 'SELECT unidad_id FROM titulares WHERE id = app_titular()';
/** Qué ve y qué escribe el residente. Todo lo que no está aquí: cero filas y nada de escritura. */
const LEE: Record<string, string> = {
  titulares: 'id = app_titular()',
  vehiculos: 'titular_id = app_titular()',
  tags: 'titular_id = app_titular()',
  tickets: 'titular_id = app_titular()',
  ticket_renglones: 'ticket_id IN (SELECT id FROM tickets WHERE titular_id = app_titular())',
  unidades: `id = (${DE_TITULAR})`,
  calles: `id = (SELECT calle_id FROM unidades WHERE id = (${DE_TITULAR}))`,
  marbetes: 'vehiculo_id IN (SELECT id FROM vehiculos WHERE titular_id = app_titular())',
  privadas: 'true',
  logos: 'true',
};
const ACTUALIZA: Record<string, string> = { titulares: 'id = app_titular()', vehiculos: 'titular_id = app_titular()' };
const INSERTA: Record<string, string> = { bitacora: 'usuario_id IS NULL AND cuenta_residente_id = app_cuenta()' };

const PUBLICAS = [
  'residente_estado_correo(text)',
  'residente_limite(text, interval, integer, boolean)',
  'residente_emitir_codigo(uuid, text, text, text, text)',
  'residente_verificar_codigo(text, text, text, text)',
  'residente_fijar_contrasena(text, text, text, text, text)',
  'residente_buscar_cuenta(text)',
  'residente_crear_sesion(uuid, text)',
  'residente_resolver_sesion(text)',
  'residente_fijar_titular(text, uuid)',
  'residente_cerrar_sesion(text)',
  'residente_eliminar_cuenta(uuid)',
];
const INTERNAS = ['residente_titulares(text)'];

export class Residentes1795733700000 implements MigrationInterface {
  name = 'Residentes1795733700000';

  public async up(q: QueryRunner): Promise<void> {
    // --- Tablas globales ---
    await q.query(`CREATE TABLE cuentas_residente (
      id uuid NOT NULL DEFAULT gen_random_uuid(), correo text NOT NULL, hash text NOT NULL,
      creada_en timestamptz NOT NULL DEFAULT now(), contrasena_en timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT cuentas_residente_pk PRIMARY KEY (id), CONSTRAINT cuentas_residente_correo_uq UNIQUE (correo),
      CONSTRAINT cuentas_residente_correo_ck CHECK (correo = lower(correo)))`);
    await q.query(`CREATE TABLE sesiones_residente (
      id uuid NOT NULL DEFAULT gen_random_uuid(), cuenta_id uuid NOT NULL, token_sha256 text NOT NULL,
      titular_activo_id uuid, creada_en timestamptz NOT NULL DEFAULT now(), ultima_actividad timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT sesiones_residente_pk PRIMARY KEY (id), CONSTRAINT sesiones_residente_token_uq UNIQUE (token_sha256),
      CONSTRAINT sesiones_residente_cuenta_fk FOREIGN KEY (cuenta_id) REFERENCES cuentas_residente (id) ON DELETE CASCADE)`);
    await q.query('CREATE INDEX sesiones_residente_cuenta_ix ON sesiones_residente (cuenta_id)');
    await q.query(`CREATE TABLE codigos_residente (
      id uuid NOT NULL, correo text NOT NULL, proposito text NOT NULL, codigo_sha256 text NOT NULL,
      creado_en timestamptz NOT NULL DEFAULT now(), expira_en timestamptz NOT NULL, intentos integer NOT NULL DEFAULT 0,
      usado_en timestamptz, verificacion_sha256 text, verificacion_hasta timestamptz,
      CONSTRAINT codigos_residente_pk PRIMARY KEY (id),
      CONSTRAINT codigos_residente_proposito_ck CHECK (proposito IN ('activar', 'recuperar')),
      CONSTRAINT codigos_residente_intentos_ck CHECK (intentos BETWEEN 0 AND 5))`);
    await q.query('CREATE INDEX codigos_residente_ix ON codigos_residente (correo, proposito, creado_en)');
    await q.query(`CREATE TABLE limites_residente (
      id bigserial NOT NULL, llave text NOT NULL, en timestamptz NOT NULL DEFAULT now(), CONSTRAINT limites_residente_pk PRIMARY KEY (id))`);
    await q.query('CREATE INDEX limites_residente_ix ON limites_residente (llave, en)');

    await q.query('GRANT SELECT, INSERT, UPDATE, DELETE ON cuentas_residente, sesiones_residente, codigos_residente, limites_residente TO keyloop_acceso');
    await q.query('GRANT USAGE ON SEQUENCE limites_residente_id_seq TO keyloop_acceso');
    await q.query('GRANT SELECT ON titulares, unidades TO keyloop_acceso');
    for (const t of NUEVAS) {
      await q.query(`ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY`);
      await q.query(`ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`);
      await q.query(`CREATE POLICY acceso ON ${t} TO keyloop_acceso USING (true) WITH CHECK (true)`);
    }
    for (const t of ['titulares', 'unidades']) await q.query(`CREATE POLICY acceso_residente ON ${t} FOR SELECT TO keyloop_acceso USING (true)`);
    await q.query("CREATE INDEX titulares_correo_residente ON titulares (correo) WHERE tipo = 'residente' AND estado = 'activo' AND correo IS NOT NULL");

    // --- Bitácora: el autor puede ser una cuenta de residente ---
    await q.query('ALTER TABLE bitacora ADD COLUMN cuenta_residente_id uuid');
    await q.query('ALTER TABLE bitacora ALTER COLUMN usuario_id DROP NOT NULL');
    await q.query('ALTER TABLE bitacora ADD CONSTRAINT bitacora_autor_ck CHECK (num_nonnulls(usuario_id, cuenta_residente_id) = 1)');

    // --- Contexto y políticas restrictivas del rol residente ---
    await q.query("CREATE FUNCTION app_es_residente() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT COALESCE(current_setting('app.rol', true) = 'residente', false) $$");
    await q.query("CREATE FUNCTION app_titular() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('app.titular_id', true), '')::uuid $$");
    await q.query("CREATE FUNCTION app_cuenta() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('app.cuenta_id', true), '')::uuid $$");
    for (const t of [...DE_LA_001, ...NUEVAS]) {
      const nada = 'NOT app_es_residente()';
      const con = (c?: string) => (c ? `NOT app_es_residente() OR (${c})` : nada);
      await q.query(`CREATE POLICY residente_select ON ${t} AS RESTRICTIVE FOR SELECT TO keyloop_app USING (${con(LEE[t])})`);
      await q.query(`CREATE POLICY residente_insert ON ${t} AS RESTRICTIVE FOR INSERT TO keyloop_app WITH CHECK (${con(INSERTA[t])})`);
      await q.query(`CREATE POLICY residente_update ON ${t} AS RESTRICTIVE FOR UPDATE TO keyloop_app USING (${con(ACTUALIZA[t])}) WITH CHECK (${con(ACTUALIZA[t])})`);
      await q.query(`CREATE POLICY residente_delete ON ${t} AS RESTRICTIVE FOR DELETE TO keyloop_app USING (${nada})`);
    }

    // --- Funciones SECURITY DEFINER ---
    await q.query('GRANT CREATE ON SCHEMA public TO keyloop_acceso');
    await q.query('SET LOCAL ROLE keyloop_acceso');
    const definer = 'LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp';
    const conflicto = '#variable_conflict use_column';

    // Interna: los residentes activos de privadas activas cuyo correo en la ficha de la caja es ese correo (REQ-R15).
    await q.query(`
      CREATE FUNCTION residente_titulares(p_correo text)
      RETURNS TABLE (titular_id uuid, empresa_id uuid, privada_id uuid, privada_nombre text, unidad_clave text, nombre text) ${definer} AS $$
      ${conflicto}
      BEGIN
        RETURN QUERY
        SELECT t.id, t.empresa_id, t.privada_id, p.nombre, u.clave, t.nombre
        FROM titulares t
        JOIN privadas p ON p.id = t.privada_id AND p.estado = 'activa'
        LEFT JOIN unidades u ON u.id = t.unidad_id
        WHERE t.correo = lower(p_correo) AND t.tipo = 'residente' AND t.estado = 'activo'
        ORDER BY p.nombre, u.clave, t.nombre, t.id;
      END $$`);

    await q.query(`
      CREATE FUNCTION residente_estado_correo(p_correo text) RETURNS text ${definer} AS $$
      DECLARE c text := lower(btrim(p_correo));
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM residente_titulares(c)) THEN RETURN 'no_registrado'; END IF;
        IF EXISTS (SELECT 1 FROM cuentas_residente a WHERE a.correo = c) THEN RETURN 'contrasena'; END IF;
        RETURN 'codigo';
      END $$`);

    // Cuenta y registra en una sola llamada; el candado por llave evita que dos peticiones simultáneas pasen las dos.
    await q.query(`
      CREATE FUNCTION residente_limite(p_llave text, p_ventana interval, p_max integer, p_registrar boolean)
      RETURNS TABLE (permitido boolean, reintentar_en integer) ${definer} AS $$
      ${conflicto}
      DECLARE n integer; libera timestamptz;
      BEGIN
        PERFORM pg_advisory_xact_lock(hashtext(p_llave));
        SELECT count(*) INTO n FROM limites_residente l WHERE l.llave = p_llave AND l.en > now() - p_ventana;
        IF n >= p_max THEN
          SELECT l.en INTO libera FROM limites_residente l WHERE l.llave = p_llave AND l.en > now() - p_ventana
            ORDER BY l.en OFFSET (n - p_max) LIMIT 1;
          RETURN QUERY SELECT false, GREATEST(1, ceil(extract(epoch FROM (libera + p_ventana - now())))::integer);
          RETURN;
        END IF;
        IF p_registrar THEN
          DELETE FROM limites_residente l WHERE l.en < now() - interval '2 days';
          INSERT INTO limites_residente (llave) VALUES (p_llave);
        END IF;
        RETURN QUERY SELECT true, 0;
      END $$`);

    // REQ-R19: por correo 1 cada 60 s, 5 por hora y 10 por día; por red 20 por hora. La función nunca recibe el código en claro.
    await q.query(`
      CREATE FUNCTION residente_emitir_codigo(p_id uuid, p_correo text, p_proposito text, p_codigo_sha text, p_ip text)
      RETURNS TABLE (estado text, reintentar_en integer) ${definer} AS $$
      ${conflicto}
      DECLARE c text := lower(btrim(p_correo)); ultimo timestamptz; n integer; libera timestamptz; ip record;
      BEGIN
        PERFORM pg_advisory_xact_lock(hashtext('codigo:' || c));
        SELECT max(k.creado_en) INTO ultimo FROM codigos_residente k WHERE k.correo = c;
        IF ultimo > now() - interval '60 seconds' THEN
          RETURN QUERY SELECT 'espera', GREATEST(1, ceil(60 - extract(epoch FROM (now() - ultimo)))::integer);
          RETURN;
        END IF;
        SELECT count(*) INTO n FROM codigos_residente k WHERE k.correo = c AND k.creado_en > now() - interval '1 hour';
        IF n >= 5 THEN
          SELECT k.creado_en INTO libera FROM codigos_residente k WHERE k.correo = c AND k.creado_en > now() - interval '1 hour'
            ORDER BY k.creado_en OFFSET (n - 5) LIMIT 1;
          RETURN QUERY SELECT 'limite', GREATEST(1, ceil(extract(epoch FROM (libera + interval '1 hour' - now())))::integer);
          RETURN;
        END IF;
        SELECT count(*) INTO n FROM codigos_residente k WHERE k.correo = c AND k.creado_en > now() - interval '1 day';
        IF n >= 10 THEN
          SELECT k.creado_en INTO libera FROM codigos_residente k WHERE k.correo = c AND k.creado_en > now() - interval '1 day'
            ORDER BY k.creado_en OFFSET (n - 10) LIMIT 1;
          RETURN QUERY SELECT 'limite', GREATEST(1, ceil(extract(epoch FROM (libera + interval '1 day' - now())))::integer);
          RETURN;
        END IF;
        IF p_ip IS NOT NULL THEN
          SELECT * INTO ip FROM residente_limite('envio:ip:' || p_ip, interval '1 hour', 20, true);
          IF NOT ip.permitido THEN
            RETURN QUERY SELECT 'limite', ip.reintentar_en;
            RETURN;
          END IF;
        END IF;
        -- Un código nuevo invalida los anteriores del mismo correo y propósito (REQ-R18).
        UPDATE codigos_residente k SET usado_en = now() WHERE k.correo = c AND k.proposito = p_proposito AND k.usado_en IS NULL;
        INSERT INTO codigos_residente (id, correo, proposito, codigo_sha256, expira_en)
          VALUES (p_id, c, p_proposito, p_codigo_sha, now() + interval '10 minutes');
        RETURN QUERY SELECT 'emitido', 0;
      END $$`);

    // REQ-R3: 10 minutos y 5 intentos. El quinto fallo ya responde 'agotado'. Correcto: guarda la verificación (15 min, un solo uso).
    await q.query(`
      CREATE FUNCTION residente_verificar_codigo(p_correo text, p_proposito text, p_codigo_sha text, p_verificacion_sha text)
      RETURNS TABLE (resultado text, intentos_restantes integer) ${definer} AS $$
      ${conflicto}
      DECLARE r codigos_residente%ROWTYPE; c text := lower(btrim(p_correo));
      BEGIN
        SELECT * INTO r FROM codigos_residente k WHERE k.correo = c AND k.proposito = p_proposito AND k.usado_en IS NULL
          ORDER BY k.creado_en DESC LIMIT 1 FOR UPDATE;
        IF NOT FOUND THEN RETURN QUERY SELECT 'sin_codigo', 0; RETURN; END IF;
        IF r.expira_en <= now() THEN RETURN QUERY SELECT 'vencido', 0; RETURN; END IF;
        IF r.intentos >= 5 THEN RETURN QUERY SELECT 'agotado', 0; RETURN; END IF;
        IF r.codigo_sha256 = p_codigo_sha THEN
          UPDATE codigos_residente k SET usado_en = now(), verificacion_sha256 = p_verificacion_sha, verificacion_hasta = now() + interval '15 minutes' WHERE k.id = r.id;
          RETURN QUERY SELECT 'ok', 0;
          RETURN;
        END IF;
        UPDATE codigos_residente k SET intentos = k.intentos + 1 WHERE k.id = r.id;
        IF r.intentos + 1 >= 5 THEN RETURN QUERY SELECT 'agotado', 0; ELSE RETURN QUERY SELECT 'incorrecto', 4 - r.intentos; END IF;
      END $$`);

    // Sesión nueva (al entrar con contraseña; activar y recuperar la crean dentro de `residente_fijar_contrasena`); si la cuenta ve un solo titular, ese queda como activo.
    await q.query(`
      CREATE FUNCTION residente_crear_sesion(p_cuenta uuid, p_token_sha text) RETURNS void ${definer} AS $$
      DECLARE c text; ids uuid[];
      BEGIN
        SELECT a.correo INTO c FROM cuentas_residente a WHERE a.id = p_cuenta;
        SELECT array_agg(t.titular_id) INTO ids FROM residente_titulares(c) t;
        INSERT INTO sesiones_residente (cuenta_id, token_sha256, titular_activo_id)
          VALUES (p_cuenta, p_token_sha, CASE WHEN cardinality(ids) = 1 THEN ids[1] END);
      END $$`);

    // Consume la verificación: activar crea la cuenta; recuperar cambia el hash y borra TODAS las sesiones. En los dos casos abre una sesión nueva.
    await q.query(`
      CREATE FUNCTION residente_fijar_contrasena(p_correo text, p_proposito text, p_verificacion_sha text, p_hash text, p_token_sha text)
      RETURNS TABLE (resultado text, cuenta_id uuid) ${definer} AS $$
      ${conflicto}
      DECLARE c text := lower(btrim(p_correo)); cod uuid; cuenta uuid;
      BEGIN
        PERFORM pg_advisory_xact_lock(hashtext('cuenta:' || c));
        SELECT k.id INTO cod FROM codigos_residente k
          WHERE k.correo = c AND k.proposito = p_proposito AND k.verificacion_sha256 = p_verificacion_sha AND k.verificacion_hasta > now() FOR UPDATE;
        IF cod IS NULL THEN RETURN QUERY SELECT 'verificacion_invalida', NULL::uuid; RETURN; END IF;
        IF p_proposito = 'activar' THEN
          IF EXISTS (SELECT 1 FROM cuentas_residente a WHERE a.correo = c) THEN RETURN QUERY SELECT 'cuenta_ya_existe', NULL::uuid; RETURN; END IF;
          INSERT INTO cuentas_residente (correo, hash) VALUES (c, p_hash) RETURNING id INTO cuenta;
        ELSE
          UPDATE cuentas_residente a SET hash = p_hash, contrasena_en = now() WHERE a.correo = c RETURNING a.id INTO cuenta;
          IF cuenta IS NULL THEN RETURN QUERY SELECT 'verificacion_invalida', NULL::uuid; RETURN; END IF;
          DELETE FROM sesiones_residente s WHERE s.cuenta_id = cuenta;
        END IF;
        UPDATE codigos_residente k SET verificacion_sha256 = NULL, verificacion_hasta = NULL WHERE k.id = cod;
        PERFORM residente_crear_sesion(cuenta, p_token_sha);
        RETURN QUERY SELECT 'ok', cuenta;
      END $$`);

    await q.query(`
      CREATE FUNCTION residente_buscar_cuenta(p_correo text) RETURNS TABLE (id uuid, hash text) ${definer} AS $$
      BEGIN
        RETURN QUERY SELECT a.id, a.hash FROM cuentas_residente a WHERE a.correo = lower(btrim(p_correo));
      END $$`);

    // Sin vida máxima ni inactividad (Q-R13): la sesión vale hasta que se borra. Sin titular activo válido: nulo (o el único que haya).
    await q.query(`
      CREATE FUNCTION residente_resolver_sesion(p_token_sha text)
      RETURNS TABLE (sesion_id uuid, cuenta_id uuid, correo text, titulares jsonb, titular_activo_id uuid) ${definer} AS $$
      ${conflicto}
      DECLARE s sesiones_residente%ROWTYPE; c text; lista jsonb; activo uuid;
      BEGIN
        UPDATE sesiones_residente x SET ultima_actividad = now() WHERE x.token_sha256 = p_token_sha RETURNING * INTO s;
        IF NOT FOUND THEN RETURN; END IF;
        SELECT a.correo INTO c FROM cuentas_residente a WHERE a.id = s.cuenta_id;
        SELECT COALESCE(jsonb_agg(jsonb_build_object('id', t.titular_id, 'empresaId', t.empresa_id, 'privadaId', t.privada_id,
                 'privadaNombre', t.privada_nombre, 'unidad', t.unidad_clave, 'nombre', t.nombre)), '[]'::jsonb)
          INTO lista FROM residente_titulares(c) t;
        IF s.titular_activo_id IS NOT NULL AND lista @> jsonb_build_array(jsonb_build_object('id', s.titular_activo_id)) THEN
          activo := s.titular_activo_id;
        ELSIF jsonb_array_length(lista) = 1 THEN
          activo := (lista -> 0 ->> 'id')::uuid;
        END IF;
        RETURN QUERY SELECT s.id, s.cuenta_id, c, lista, activo;
      END $$`);

    await q.query(`
      CREATE FUNCTION residente_fijar_titular(p_token_sha text, p_titular uuid) RETURNS boolean ${definer} AS $$
      DECLARE n integer;
      BEGIN
        UPDATE sesiones_residente s SET titular_activo_id = p_titular FROM cuentas_residente a
        WHERE s.token_sha256 = p_token_sha AND a.id = s.cuenta_id
          AND EXISTS (SELECT 1 FROM residente_titulares(a.correo) t WHERE t.titular_id = p_titular);
        GET DIAGNOSTICS n = ROW_COUNT;
        RETURN n > 0;
      END $$`);

    await q.query(`
      CREATE FUNCTION residente_cerrar_sesion(p_token_sha text) RETURNS void ${definer} AS $$
      BEGIN DELETE FROM sesiones_residente s WHERE s.token_sha256 = p_token_sha; END $$`);

    // REQ-R24: borra la cuenta (sesiones en cascada), sus códigos y sus límites de entrada. No toca titulares ni bitácora.
    await q.query(`
      CREATE FUNCTION residente_eliminar_cuenta(p_cuenta uuid) RETURNS void ${definer} AS $$
      DECLARE c text;
      BEGIN
        SELECT a.correo INTO c FROM cuentas_residente a WHERE a.id = p_cuenta;
        IF c IS NULL THEN RETURN; END IF;
        DELETE FROM cuentas_residente a WHERE a.id = p_cuenta;
        DELETE FROM codigos_residente k WHERE k.correo = c;
        DELETE FROM limites_residente l WHERE l.llave = 'entrar:' || c;
      END $$`);

    await q.query('RESET ROLE');
    await q.query('REVOKE CREATE ON SCHEMA public FROM keyloop_acceso');
    for (const f of [...INTERNAS, ...PUBLICAS]) await q.query(`REVOKE ALL ON FUNCTION ${f} FROM PUBLIC`);
    for (const f of PUBLICAS) await q.query(`GRANT EXECUTE ON FUNCTION ${f} TO keyloop_app`);
  }

  public async down(q: QueryRunner): Promise<void> {
    for (const f of [...PUBLICAS, ...INTERNAS].reverse()) await q.query(`DROP FUNCTION IF EXISTS ${f}`);
    for (const t of [...DE_LA_001, ...NUEVAS]) {
      for (const p of ['select', 'insert', 'update', 'delete']) await q.query(`DROP POLICY IF EXISTS residente_${p} ON ${t}`);
    }
    for (const f of ['app_cuenta()', 'app_titular()', 'app_es_residente()']) await q.query(`DROP FUNCTION IF EXISTS ${f}`);
    await q.query('ALTER TABLE bitacora DROP CONSTRAINT IF EXISTS bitacora_autor_ck');
    await q.query('ALTER TABLE bitacora DROP COLUMN IF EXISTS cuenta_residente_id');
    await q.query('ALTER TABLE bitacora ALTER COLUMN usuario_id SET NOT NULL');
    await q.query('DROP INDEX IF EXISTS titulares_correo_residente');
    for (const t of ['titulares', 'unidades']) await q.query(`DROP POLICY IF EXISTS acceso_residente ON ${t}`);
    await q.query('REVOKE SELECT ON titulares, unidades FROM keyloop_acceso');
    for (const t of [...NUEVAS].reverse()) await q.query(`DROP TABLE IF EXISTS ${t}`);
  }
}
