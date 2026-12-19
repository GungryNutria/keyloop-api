import type { QueryRunner } from 'typeorm';

/**
 * SQL de las funciones `residente_*` que dependen de la identidad de la cuenta (correo en la PoC, celular desde la spec 020).
 * Vive fuera de `migraciones/` porque el glob de migraciones toma toda función exportada como migración. Lo usan
 * `1797276100000-residente-celular` y `1797276200000-residente-sesion-web`; no lo cambies: es parte de migraciones ya aplicadas.
 */

export type Identidad = 'correo' | 'celular';

export const definer = 'LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp';
const conflicto = '#variable_conflict use_column';

/** Firma (para DROP, REVOKE y GRANT) de cada función que depende de la identidad. `residente_titulares` es interna. */
export function firmas(id: Identidad) {
  return {
    internas: ['residente_titulares(text)'],
    publicas: [
      `residente_estado_${id}(text)`,
      'residente_emitir_codigo(uuid, text, text, text, text)',
      'residente_verificar_codigo(text, text, text, text)',
      'residente_fijar_contrasena(text, text, text, text, text)',
      'residente_buscar_cuenta(text)',
      'residente_crear_sesion(uuid, text)',
      'residente_resolver_sesion(text)',
      'residente_fijar_titular(text, uuid)',
      'residente_eliminar_cuenta(uuid)',
      'residente_verificacion_vigente(text, text, text)',
    ],
  };
}

/**
 * El SQL de las funciones con esa identidad. Con `correo` es exactamente el de `1795733700000-residentes` y
 * `1795733800000-residentes-endurecer` (para `down`); con `celular` la app ya manda los 10 dígitos normalizados.
 * Orden: primero las que otras usan (`residente_titulares`, `residente_crear_sesion`).
 */
export function funciones(id: Identidad): string[] {
  const p = `p_${id}`;
  const norm = (x: string) => (id === 'correo' ? `lower(btrim(${x}))` : `btrim(${x})`);
  const filtro = id === 'correo' ? 't.correo = lower(p_correo)' : "t.celular = p_celular AND p_celular <> '0000000000'";
  return [
    `CREATE FUNCTION residente_titulares(${p} text)
      RETURNS TABLE (titular_id uuid, empresa_id uuid, privada_id uuid, privada_nombre text, unidad_clave text, nombre text) ${definer} AS $$
      ${conflicto}
      BEGIN
        RETURN QUERY
        SELECT t.id, t.empresa_id, t.privada_id, p.nombre, u.clave, t.nombre
        FROM titulares t
        JOIN privadas p ON p.id = t.privada_id AND p.estado = 'activa'
        LEFT JOIN unidades u ON u.id = t.unidad_id
        WHERE ${filtro} AND t.tipo = 'residente' AND t.estado = 'activo'
        ORDER BY p.nombre, u.clave, t.nombre, t.id;
      END $$`,
    `CREATE FUNCTION residente_estado_${id}(${p} text) RETURNS text ${definer} AS $$
      DECLARE c text := ${norm(p)};
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM residente_titulares(c)) THEN RETURN 'no_registrado'; END IF;
        IF EXISTS (SELECT 1 FROM cuentas_residente a WHERE a.${id} = c) THEN RETURN 'contrasena'; END IF;
        RETURN 'codigo';
      END $$`,
    `CREATE FUNCTION residente_emitir_codigo(p_id uuid, ${p} text, p_proposito text, p_codigo_sha text, p_ip text)
      RETURNS TABLE (estado text, reintentar_en integer) ${definer} AS $$
      ${conflicto}
      DECLARE c text := ${norm(p)}; ultimo timestamptz; n integer; libera timestamptz; ip record;
      BEGIN
        PERFORM pg_advisory_xact_lock(hashtext('codigo:' || c));
        SELECT max(k.creado_en) INTO ultimo FROM codigos_residente k WHERE k.${id} = c;
        IF ultimo > now() - interval '60 seconds' THEN
          RETURN QUERY SELECT 'espera', GREATEST(1, ceil(60 - extract(epoch FROM (now() - ultimo)))::integer);
          RETURN;
        END IF;
        SELECT count(*) INTO n FROM codigos_residente k WHERE k.${id} = c AND k.creado_en > now() - interval '1 hour';
        IF n >= 5 THEN
          SELECT k.creado_en INTO libera FROM codigos_residente k WHERE k.${id} = c AND k.creado_en > now() - interval '1 hour'
            ORDER BY k.creado_en OFFSET (n - 5) LIMIT 1;
          RETURN QUERY SELECT 'limite', GREATEST(1, ceil(extract(epoch FROM (libera + interval '1 hour' - now())))::integer);
          RETURN;
        END IF;
        SELECT count(*) INTO n FROM codigos_residente k WHERE k.${id} = c AND k.creado_en > now() - interval '1 day';
        IF n >= 10 THEN
          SELECT k.creado_en INTO libera FROM codigos_residente k WHERE k.${id} = c AND k.creado_en > now() - interval '1 day'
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
        UPDATE codigos_residente k SET usado_en = now() WHERE k.${id} = c AND k.proposito = p_proposito AND k.usado_en IS NULL;
        INSERT INTO codigos_residente (id, ${id}, proposito, codigo_sha256, expira_en)
          VALUES (p_id, c, p_proposito, p_codigo_sha, now() + interval '10 minutes');
        RETURN QUERY SELECT 'emitido', 0;
      END $$`,
    `CREATE FUNCTION residente_verificar_codigo(${p} text, p_proposito text, p_codigo_sha text, p_verificacion_sha text)
      RETURNS TABLE (resultado text, intentos_restantes integer) ${definer} AS $$
      ${conflicto}
      DECLARE r codigos_residente%ROWTYPE; c text := ${norm(p)};
      BEGIN
        SELECT * INTO r FROM codigos_residente k WHERE k.${id} = c AND k.proposito = p_proposito AND k.usado_en IS NULL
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
      END $$`,
    `CREATE FUNCTION residente_crear_sesion(p_cuenta uuid, p_token_sha text) RETURNS void ${definer} AS $$
      DECLARE c text; ids uuid[];
      BEGIN
        SELECT a.${id} INTO c FROM cuentas_residente a WHERE a.id = p_cuenta;
        SELECT array_agg(t.titular_id) INTO ids FROM residente_titulares(c) t;
        INSERT INTO sesiones_residente (cuenta_id, token_sha256, titular_activo_id)
          VALUES (p_cuenta, p_token_sha, CASE WHEN cardinality(ids) = 1 THEN ids[1] END);
      END $$`,
    `CREATE FUNCTION residente_fijar_contrasena(${p} text, p_proposito text, p_verificacion_sha text, p_hash text, p_token_sha text)
      RETURNS TABLE (resultado text, cuenta_id uuid) ${definer} AS $$
      ${conflicto}
      DECLARE c text := ${norm(p)}; cod uuid; cuenta uuid;
      BEGIN
        PERFORM pg_advisory_xact_lock(hashtext('cuenta:' || c));
        SELECT k.id INTO cod FROM codigos_residente k
          WHERE k.${id} = c AND k.proposito = p_proposito AND k.verificacion_sha256 = p_verificacion_sha AND k.verificacion_hasta > now() FOR UPDATE;
        IF cod IS NULL THEN RETURN QUERY SELECT 'verificacion_invalida', NULL::uuid; RETURN; END IF;
        IF p_proposito = 'activar' THEN
          IF EXISTS (SELECT 1 FROM cuentas_residente a WHERE a.${id} = c) THEN RETURN QUERY SELECT 'cuenta_ya_existe', NULL::uuid; RETURN; END IF;
          INSERT INTO cuentas_residente (${id}, hash) VALUES (c, p_hash) RETURNING id INTO cuenta;
        ELSE
          UPDATE cuentas_residente a SET hash = p_hash, contrasena_en = now() WHERE a.${id} = c RETURNING a.id INTO cuenta;
          IF cuenta IS NULL THEN RETURN QUERY SELECT 'verificacion_invalida', NULL::uuid; RETURN; END IF;
          DELETE FROM sesiones_residente s WHERE s.cuenta_id = cuenta;
        END IF;
        UPDATE codigos_residente k SET verificacion_sha256 = NULL, verificacion_hasta = NULL WHERE k.id = cod;
        PERFORM residente_crear_sesion(cuenta, p_token_sha);
        RETURN QUERY SELECT 'ok', cuenta;
      END $$`,
    `CREATE FUNCTION residente_buscar_cuenta(${p} text) RETURNS TABLE (id uuid, hash text) ${definer} AS $$
      BEGIN
        RETURN QUERY SELECT a.id, a.hash FROM cuentas_residente a WHERE a.${id} = ${norm(p)};
      END $$`,
    `CREATE FUNCTION residente_resolver_sesion(p_token_sha text)
      RETURNS TABLE (sesion_id uuid, cuenta_id uuid, ${id} text, titulares jsonb, titular_activo_id uuid) ${definer} AS $$
      ${conflicto}
      DECLARE s sesiones_residente%ROWTYPE; c text; lista jsonb; activo uuid;
      BEGIN
        UPDATE sesiones_residente x SET ultima_actividad = now() WHERE x.token_sha256 = p_token_sha RETURNING * INTO s;
        IF NOT FOUND THEN RETURN; END IF;
        SELECT a.${id} INTO c FROM cuentas_residente a WHERE a.id = s.cuenta_id;
        SELECT COALESCE(jsonb_agg(jsonb_build_object('id', t.titular_id, 'empresaId', t.empresa_id, 'privadaId', t.privada_id,
                 'privadaNombre', t.privada_nombre, 'unidad', t.unidad_clave, 'nombre', t.nombre)), '[]'::jsonb)
          INTO lista FROM residente_titulares(c) t;
        IF s.titular_activo_id IS NOT NULL AND lista @> jsonb_build_array(jsonb_build_object('id', s.titular_activo_id)) THEN
          activo := s.titular_activo_id;
        ELSIF jsonb_array_length(lista) = 1 THEN
          activo := (lista -> 0 ->> 'id')::uuid;
        END IF;
        RETURN QUERY SELECT s.id, s.cuenta_id, c, lista, activo;
      END $$`,
    `CREATE FUNCTION residente_fijar_titular(p_token_sha text, p_titular uuid) RETURNS boolean ${definer} AS $$
      DECLARE n integer;
      BEGIN
        UPDATE sesiones_residente s SET titular_activo_id = p_titular FROM cuentas_residente a
        WHERE s.token_sha256 = p_token_sha AND a.id = s.cuenta_id
          AND EXISTS (SELECT 1 FROM residente_titulares(a.${id}) t WHERE t.titular_id = p_titular);
        GET DIAGNOSTICS n = ROW_COUNT;
        RETURN n > 0;
      END $$`,
    `CREATE FUNCTION residente_eliminar_cuenta(p_cuenta uuid) RETURNS void ${definer} AS $$
      DECLARE c text;
      BEGIN
        SELECT a.${id} INTO c FROM cuentas_residente a WHERE a.id = p_cuenta;
        IF c IS NULL THEN RETURN; END IF;
        DELETE FROM cuentas_residente a WHERE a.id = p_cuenta;
        DELETE FROM codigos_residente k WHERE k.${id} = c;
        DELETE FROM limites_residente l WHERE l.llave = 'entrar:' || c;
      END $$`,
    `CREATE FUNCTION residente_verificacion_vigente(${p} text, p_proposito text, p_verificacion_sha text) RETURNS boolean ${definer} AS $$
      BEGIN
        RETURN EXISTS (SELECT 1 FROM codigos_residente k WHERE k.${id} = ${norm(p)} AND k.proposito = p_proposito
                       AND k.verificacion_sha256 = p_verificacion_sha AND k.verificacion_hasta > now());
      END $$`,
  ];
}

/** Ejecuta `cuerpo` como `keyloop_acceso` (dueño de las funciones `residente_*`, como en `1795733700000-residentes`). */
export async function comoAcceso(q: QueryRunner, cuerpo: () => Promise<void>): Promise<void> {
  await q.query('GRANT CREATE ON SCHEMA public TO keyloop_acceso');
  await q.query('SET LOCAL ROLE keyloop_acceso');
  await cuerpo();
  await q.query('RESET ROLE');
  await q.query('REVOKE CREATE ON SCHEMA public FROM keyloop_acceso');
}

/** Permisos de siempre: nada para PUBLIC; las públicas, solo a `keyloop_app`. */
export async function permisos(q: QueryRunner, internas: string[], publicas: string[]): Promise<void> {
  for (const f of [...internas, ...publicas]) await q.query(`REVOKE ALL ON FUNCTION ${f} FROM PUBLIC`);
  for (const f of publicas) await q.query(`GRANT EXECUTE ON FUNCTION ${f} TO keyloop_app`);
}
