import { MigrationInterface, QueryRunner } from 'typeorm';
import { comoAcceso, definer } from '../sql-residente';

/**
 * Spec 020 F2, T-4: alertas del pago en línea, latido del barrido, `tickets.autor_sistema` fijo y GRANT por columnas. Escrita a mano e
 * idempotente.
 * - `pagos_en_linea.estado_desde`: desde cuándo el pago está en su estado (lo fija `PagosDb.pasar` al cambiar de estado). Mide los «más de
 *   48 h» de la alerta `SIN_CONCILIAR` (un `por_reembolsar` recién anulado de un pago viejo no lleva alerta por su `creado_en`). Los que ya
 *   existen toman su `actualizado_en`. Índice por `ticket_id` (la anulación busca el pago de su ticket).
 * - `pagos_en_linea_alertas`: una alerta por pago, tipo y variante (`core/pago-en-linea.ts#TipoAlertaPago`). La inserta solo el rol
 *   `pasarela` (confirmación, barrido, anulación); el panel (supervisor y administrador, `pago.resolverAlerta`) solo la resuelve, con
 *   GRANT por columnas (`resuelta_en`, `resuelta_por`, `resolucion`). Un trigger rechaza (42501, también al dueño) cambiar lo demás,
 *   resolverla dos veces, borrarla o truncarla. Las 4 `residente_*` sin nada para el residente: las alertas nunca le hablan.
 * - `pagos_barrido_latido`: una sola fila con la última corrida completa del barrido y su resumen. La escribe `pagos_barrido_latir()`
 *   (SECURITY DEFINER de `keyloop_acceso`: el barrido no tiene privada) y la lee el panel.
 * - `pagos_sin_conciliar(horas)` (SECURITY DEFINER): los pagos `creando`, `pendiente` o `por_reembolsar` quietos más de `horas` que todavía
 *   no tienen su alerta `SIN_CONCILIAR`.
 * - `tickets_autor_sistema_fijo`: un trigger rechaza (42501, también al dueño) cambiar `tickets.autor_sistema` (pendiente de la T-1).
 * - N6 (review #92): `keyloop_acceso` lee de `pagos_en_linea` solo las columnas que usan sus funciones (sin IP, borrador, cuenta ni
 *   URL), y `keyloop_app` actualiza solo las columnas que no son congeladas (el trigger `pagos_en_linea_congelado` sigue de respaldo).
 */
const OPERATIVA = 'empresa_id = app_empresa() AND privada_id = ANY(app_privadas())';
const NADA = 'NOT app_es_residente()';
const A = 'pagos_en_linea_alertas';
const L = 'pagos_barrido_latido';
const TIPOS = ['MONTO_DISTINTO', 'CARGO_DISTINTO', 'REEMBOLSO_FALLIDO', 'REEMBOLSADO_FUERA', 'CONTRACARGO', 'SIN_CONCILIAR', 'ATORADO', 'TICKET_ANULADO'];
const LATIR = 'pagos_barrido_latir(jsonb)';
const SIN_CONCILIAR = 'pagos_sin_conciliar(integer)';
/** N6: lo que leen `pago_por_cargo`, `pagos_por_conciliar` y `pagos_sin_conciliar`. */
const LEE_ACCESO = 'id, empresa_id, privada_id, proveedor, cargo_id, estado, estado_desde, reembolso_intentos, creado_en, actualizado_en';
/** N6: lo que la app cambia de un pago (`PagosDb.pasar`, `marcarConsultado`; `ip_cliente` para la retención de S24). */
const ESCRIBE_APP =
  'estado, estado_desde, cargo_id, url_pago, ip_cliente, autorizacion, pagado_en, consultado_en, ticket_id, motivo, reembolso_id, reembolso_intentos, reembolso_error, reembolsado_en, comision_centavos, actualizado_en';

async function residentes(q: QueryRunner, t: string): Promise<void> {
  for (const p of ['select', 'insert', 'update', 'delete']) await q.query(`DROP POLICY IF EXISTS residente_${p} ON ${t}`);
  await q.query(`CREATE POLICY residente_select ON ${t} AS RESTRICTIVE FOR SELECT TO keyloop_app USING (${NADA})`);
  await q.query(`CREATE POLICY residente_insert ON ${t} AS RESTRICTIVE FOR INSERT TO keyloop_app WITH CHECK (${NADA})`);
  await q.query(`CREATE POLICY residente_update ON ${t} AS RESTRICTIVE FOR UPDATE TO keyloop_app USING (${NADA}) WITH CHECK (${NADA})`);
  await q.query(`CREATE POLICY residente_delete ON ${t} AS RESTRICTIVE FOR DELETE TO keyloop_app USING (${NADA})`);
}

export class PagosAlertas1797277300000 implements MigrationInterface {
  name = 'PagosAlertas1797277300000';

  public async up(q: QueryRunner): Promise<void> {
    // --- estado_desde ---
    const yaEstaba = (await q.query("SELECT 1 FROM information_schema.columns WHERE table_name = 'pagos_en_linea' AND column_name = 'estado_desde'")).length > 0;
    if (!yaEstaba) {
      await q.query('ALTER TABLE pagos_en_linea ADD COLUMN estado_desde timestamptz NOT NULL DEFAULT now()');
      // Con FORCE el dueño no ve filas: se quita solo para el relleno, en el mismo DO (si falla, se revierte con él).
      await q.query(`DO $$ BEGIN
        EXECUTE 'ALTER TABLE pagos_en_linea NO FORCE ROW LEVEL SECURITY';
        UPDATE pagos_en_linea SET estado_desde = actualizado_en;
        EXECUTE 'ALTER TABLE pagos_en_linea FORCE ROW LEVEL SECURITY';
      END $$`);
    }
    await q.query('CREATE INDEX IF NOT EXISTS pagos_en_linea_ticket ON pagos_en_linea (ticket_id) WHERE ticket_id IS NOT NULL');

    // --- alertas ---
    await q.query(`CREATE TABLE IF NOT EXISTS ${A} (
      id uuid NOT NULL DEFAULT gen_random_uuid(), empresa_id uuid NOT NULL, privada_id uuid NOT NULL, pago_id uuid NOT NULL,
      tipo text NOT NULL, variante text NOT NULL DEFAULT '', detalle jsonb NOT NULL DEFAULT '{}',
      creada_en timestamptz NOT NULL DEFAULT now(), resuelta_en timestamptz, resuelta_por uuid, resolucion text,
      CONSTRAINT ${A}_pk PRIMARY KEY (id),
      CONSTRAINT ${A}_uq UNIQUE (pago_id, tipo, variante),
      CONSTRAINT ${A}_pago_fk FOREIGN KEY (privada_id, pago_id) REFERENCES pagos_en_linea (privada_id, id),
      CONSTRAINT ${A}_resuelta_por_fk FOREIGN KEY (empresa_id, resuelta_por) REFERENCES usuarios (empresa_id, id),
      CONSTRAINT ${A}_tipo_ck CHECK (tipo IN (${TIPOS.map((t) => `'${t}'`).join(', ')})),
      CONSTRAINT ${A}_variante_ck CHECK (length(variante) <= 60),
      CONSTRAINT ${A}_resuelta_ck CHECK ((resuelta_en IS NULL) = (resuelta_por IS NULL) AND (resuelta_en IS NULL) = (resolucion IS NULL)),
      CONSTRAINT ${A}_resolucion_ck CHECK (resolucion IS NULL OR length(btrim(resolucion)) BETWEEN 1 AND 500))`);
    await q.query(`CREATE INDEX IF NOT EXISTS ${A}_abiertas ON ${A} (privada_id, creada_en) WHERE resuelta_en IS NULL`);

    await q.query(`CREATE OR REPLACE FUNCTION pagos_en_linea_alertas_fija() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP <> 'UPDATE' THEN
          RAISE EXCEPTION 'Una alerta del pago en línea no se borra' USING ERRCODE = '42501';
        END IF;
        IF OLD.resuelta_en IS NOT NULL THEN
          RAISE EXCEPTION 'La alerta ya está resuelta' USING ERRCODE = '42501';
        END IF;
        IF NEW.id IS DISTINCT FROM OLD.id OR NEW.empresa_id IS DISTINCT FROM OLD.empresa_id OR NEW.privada_id IS DISTINCT FROM OLD.privada_id
          OR NEW.pago_id IS DISTINCT FROM OLD.pago_id OR NEW.tipo IS DISTINCT FROM OLD.tipo OR NEW.variante IS DISTINCT FROM OLD.variante
          OR NEW.detalle IS DISTINCT FROM OLD.detalle OR NEW.creada_en IS DISTINCT FROM OLD.creada_en THEN
          RAISE EXCEPTION 'Una alerta del pago en línea solo se resuelve' USING ERRCODE = '42501';
        END IF;
        RETURN NEW;
      END $$`);
    await q.query(`DROP TRIGGER IF EXISTS ${A}_fija ON ${A}`);
    await q.query(`CREATE TRIGGER ${A}_fija BEFORE UPDATE OR DELETE ON ${A} FOR EACH ROW EXECUTE FUNCTION pagos_en_linea_alertas_fija()`);
    await q.query(`DROP TRIGGER IF EXISTS ${A}_fija_truncate ON ${A}`);
    await q.query(`CREATE TRIGGER ${A}_fija_truncate BEFORE TRUNCATE ON ${A} FOR EACH STATEMENT EXECUTE FUNCTION pagos_en_linea_alertas_fija()`);

    await q.query(`ALTER TABLE ${A} ENABLE ROW LEVEL SECURITY`);
    await q.query(`ALTER TABLE ${A} FORCE ROW LEVEL SECURITY`);
    await q.query(`DROP POLICY IF EXISTS aislamiento ON ${A}`);
    await q.query(`CREATE POLICY aislamiento ON ${A} TO keyloop_app USING (${OPERATIVA}) WITH CHECK (${OPERATIVA})`);
    // Crear una alerta es solo de la pasarela (el panel la resuelve, nunca la inventa).
    await q.query(`DROP POLICY IF EXISTS pasarela_insert ON ${A}`);
    await q.query(`CREATE POLICY pasarela_insert ON ${A} AS RESTRICTIVE FOR INSERT TO keyloop_app WITH CHECK (app_es_pasarela())`);
    await residentes(q, A);
    await q.query(`GRANT SELECT, INSERT ON ${A} TO keyloop_app`);
    await q.query(`GRANT UPDATE (resuelta_en, resuelta_por, resolucion) ON ${A} TO keyloop_app`);
    // `pagos_sin_conciliar` revisa si ya tiene su alerta.
    await q.query(`GRANT SELECT (pago_id, tipo) ON ${A} TO keyloop_acceso`);
    await q.query(`DROP POLICY IF EXISTS acceso ON ${A}`);
    await q.query(`CREATE POLICY acceso ON ${A} FOR SELECT TO keyloop_acceso USING (true)`);

    // --- latido ---
    await q.query(`CREATE TABLE IF NOT EXISTS ${L} (
      id smallint NOT NULL DEFAULT 1, corrida_en timestamptz NOT NULL, resumen jsonb NOT NULL DEFAULT '{}',
      CONSTRAINT ${L}_pk PRIMARY KEY (id), CONSTRAINT ${L}_una_ck CHECK (id = 1))`);
    await q.query(`ALTER TABLE ${L} ENABLE ROW LEVEL SECURITY`);
    await q.query(`ALTER TABLE ${L} FORCE ROW LEVEL SECURITY`);
    await q.query(`DROP POLICY IF EXISTS lectura ON ${L}`);
    // Solo con contexto (una sesión del panel): sin él, como toda tabla, 0 filas.
    await q.query(`CREATE POLICY lectura ON ${L} FOR SELECT TO keyloop_app USING (app_empresa() IS NOT NULL)`);
    await residentes(q, L);
    await q.query(`GRANT SELECT ON ${L} TO keyloop_app`);
    await q.query(`GRANT SELECT, INSERT, UPDATE ON ${L} TO keyloop_acceso`);
    await q.query(`DROP POLICY IF EXISTS acceso ON ${L}`);
    await q.query(`CREATE POLICY acceso ON ${L} TO keyloop_acceso USING (true) WITH CHECK (true)`);

    // --- N6 ---
    await q.query('REVOKE SELECT ON pagos_en_linea FROM keyloop_acceso');
    await q.query(`GRANT SELECT (${LEE_ACCESO}) ON pagos_en_linea TO keyloop_acceso`);
    await q.query('REVOKE UPDATE ON pagos_en_linea FROM keyloop_app');
    await q.query(`GRANT UPDATE (${ESCRIBE_APP}) ON pagos_en_linea TO keyloop_app`);

    await comoAcceso(q, async () => {
      await q.query(`DROP FUNCTION IF EXISTS ${LATIR}`);
      await q.query(`CREATE FUNCTION pagos_barrido_latir(p_resumen jsonb) RETURNS void ${definer} AS $$
        BEGIN
          INSERT INTO pagos_barrido_latido (id, corrida_en, resumen) VALUES (1, now(), COALESCE(p_resumen, '{}'))
            ON CONFLICT (id) DO UPDATE SET corrida_en = EXCLUDED.corrida_en, resumen = EXCLUDED.resumen;
        END $$`);
      await q.query(`DROP FUNCTION IF EXISTS ${SIN_CONCILIAR}`);
      await q.query(`CREATE FUNCTION pagos_sin_conciliar(p_horas integer)
        RETURNS TABLE (pago_id uuid, empresa_id uuid, privada_id uuid, estado text) STABLE ${definer} AS $$
        BEGIN
          RETURN QUERY SELECT p.id, p.empresa_id, p.privada_id, p.estado FROM pagos_en_linea p
            WHERE p.estado IN ('creando', 'pendiente', 'por_reembolsar') AND p.estado_desde < now() - make_interval(hours => p_horas)
              AND NOT EXISTS (SELECT 1 FROM pagos_en_linea_alertas a WHERE a.pago_id = p.id AND a.tipo = 'SIN_CONCILIAR')
            ORDER BY p.estado_desde, p.id;
        END $$`);
    });
    for (const f of [LATIR, SIN_CONCILIAR]) {
      await q.query(`REVOKE ALL ON FUNCTION ${f} FROM PUBLIC`);
      await q.query(`GRANT EXECUTE ON FUNCTION ${f} TO keyloop_app`);
    }

    // --- tickets.autor_sistema no cambia ---
    await q.query(`CREATE OR REPLACE FUNCTION tickets_autor_sistema_fijo() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'El autor de sistema de un ticket no cambia' USING ERRCODE = '42501';
      END $$`);
    await q.query('DROP TRIGGER IF EXISTS tickets_autor_sistema_fijo ON tickets');
    await q.query(
      'CREATE TRIGGER tickets_autor_sistema_fijo BEFORE UPDATE ON tickets FOR EACH ROW WHEN (OLD.autor_sistema IS DISTINCT FROM NEW.autor_sistema) EXECUTE FUNCTION tickets_autor_sistema_fijo()',
    );
  }

  /** Solo dev (en producción el rollback es restaurar el respaldo): borra las alertas y el latido. */
  public async down(q: QueryRunner): Promise<void> {
    await q.query('DROP TRIGGER IF EXISTS tickets_autor_sistema_fijo ON tickets');
    await q.query('DROP FUNCTION IF EXISTS tickets_autor_sistema_fijo()');
    await comoAcceso(q, async () => {
      await q.query(`DROP FUNCTION IF EXISTS ${LATIR}`);
      await q.query(`DROP FUNCTION IF EXISTS ${SIN_CONCILIAR}`);
    });
    // Las políticas, índices, CHECKs, triggers y GRANT de cada tabla se van con ella.
    await q.query(`DROP TABLE IF EXISTS ${L}`);
    await q.query(`DROP TABLE IF EXISTS ${A}`);
    await q.query('DROP FUNCTION IF EXISTS pagos_en_linea_alertas_fija()');
    await q.query(`REVOKE SELECT (${LEE_ACCESO}) ON pagos_en_linea FROM keyloop_acceso`);
    await q.query('GRANT SELECT ON pagos_en_linea TO keyloop_acceso');
    await q.query(`REVOKE UPDATE (${ESCRIBE_APP}) ON pagos_en_linea FROM keyloop_app`);
    await q.query('GRANT UPDATE ON pagos_en_linea TO keyloop_app');
    await q.query('DROP INDEX IF EXISTS pagos_en_linea_ticket');
    await q.query('ALTER TABLE pagos_en_linea DROP COLUMN IF EXISTS estado_desde');
  }
}
