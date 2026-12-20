import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Pago en línea con tarjeta (spec 020 F2, T-2; T-0 §3 y §10). Escrita a mano e idempotente; `down` se niega si ya hay pagos.
 * - `app_es_pasarela()`: el rol de contexto `pasarela` (`ContextoSolicitud.ejecutarAutorSistema`, `PagosDb`).
 * - `privadas.pagos_en_linea_activo` (apagado por omisión; piloto en una privada, Q7). Apaga solo el Pagar: nunca las confirmaciones (S1).
 *   `copiar_configuracion` no se toca: una privada nueva arranca sin pago en línea.
 * - `pagos_en_linea`: un intento de pago con el borrador y el total congelados (lo que se cobrará, sin recalcular), su cargo en la pasarela
 *   y su estado (`core/pago-en-linea.ts`). Idempotencia por (titular, `Idempotency-Key`); a lo más un pago abierto por titular y uno por
 *   casa; `(proveedor, cargo_id)` único. Sin DELETE: la fila es el comprobante de la operación.
 * - Lo congelado es inmutable (S11): un trigger rechaza con 42501 cambiar el id, la privada, el titular, la casa, la cuenta, la llave, el
 *   borrador, el total, el periodo, el proveedor o (ya fijado) el `cargo_id`, aunque escriba el rol `pasarela`; también rechaza DELETE y
 *   TRUNCATE.
 * - RLS: `aislamiento` OPERATIVA para leer; para escribir, además el rol `pasarela` (S12: el panel no escribe, 42501). Las 4
 *   `residente_*` AS RESTRICTIVE: el residente lee solo los suyos y no escribe nada.
 * - R2 (review de la T-1): `tickets` y `bitacora` con `autor_sistema = 'pasarela'` solo los inserta el rol `pasarela` (RESTRICTIVE).
 */
const OPERATIVA = 'empresa_id = app_empresa() AND privada_id = ANY(app_privadas())';
const NADA = 'NOT app_es_residente()';
const SOLO_EL_SUYO = 'NOT app_es_residente() OR titular_id = app_titular()';
const PASARELA = "autor_sistema IS DISTINCT FROM 'pasarela' OR app_es_pasarela()";
const ESTADOS = ['creando', 'pendiente', 'expirado', 'aplicado', 'por_reembolsar', 'reembolsado', 'rechazado'];
const ABIERTOS = "estado IN ('creando', 'pendiente')";
const lista = (xs: string[]) => xs.map((x) => `'${x}'`).join(', ');

export class PagosEnLinea1797276900000 implements MigrationInterface {
  name = 'PagosEnLinea1797276900000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query("CREATE OR REPLACE FUNCTION app_es_pasarela() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT COALESCE(current_setting('app.rol', true) = 'pasarela', false) $$");
    await q.query('ALTER TABLE privadas ADD COLUMN IF NOT EXISTS pagos_en_linea_activo boolean NOT NULL DEFAULT false');

    await q.query(`CREATE TABLE IF NOT EXISTS pagos_en_linea (
      id uuid NOT NULL DEFAULT gen_random_uuid(), empresa_id uuid NOT NULL, privada_id uuid NOT NULL, titular_id uuid NOT NULL, unidad_id uuid,
      creado_por_cuenta uuid NOT NULL, llave text NOT NULL, estado text NOT NULL DEFAULT 'creando',
      borrador jsonb NOT NULL, total_centavos bigint NOT NULL, periodo date NOT NULL, expira_en timestamptz NOT NULL,
      proveedor text NOT NULL DEFAULT 'openpay', cargo_id text, url_pago text, ip_cliente text,
      autorizacion text, pagado_en timestamptz, consultado_en timestamptz, ticket_id uuid, motivo text,
      reembolso_id text, reembolso_intentos integer NOT NULL DEFAULT 0, reembolso_error text, comision_centavos bigint,
      creado_en timestamptz NOT NULL DEFAULT now(), actualizado_en timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT pagos_en_linea_pk PRIMARY KEY (id),
      CONSTRAINT pagos_en_linea_privada_id_uq UNIQUE (privada_id, id),
      CONSTRAINT pagos_en_linea_llave_uq UNIQUE (titular_id, llave),
      CONSTRAINT pagos_en_linea_cargo_uq UNIQUE (proveedor, cargo_id),
      CONSTRAINT pagos_en_linea_privada_fk FOREIGN KEY (empresa_id, privada_id) REFERENCES privadas (empresa_id, id),
      CONSTRAINT pagos_en_linea_titular_id_fk FOREIGN KEY (privada_id, titular_id) REFERENCES titulares (privada_id, id),
      CONSTRAINT pagos_en_linea_unidad_id_fk FOREIGN KEY (privada_id, unidad_id) REFERENCES unidades (privada_id, id),
      CONSTRAINT pagos_en_linea_ticket_id_fk FOREIGN KEY (privada_id, ticket_id) REFERENCES tickets (privada_id, id),
      CONSTRAINT pagos_en_linea_estado_ck CHECK (estado IN (${lista(ESTADOS)})),
      CONSTRAINT pagos_en_linea_proveedor_ck CHECK (proveedor IN ('openpay')),
      CONSTRAINT pagos_en_linea_llave_ck CHECK (length(llave) BETWEEN 1 AND 100),
      CONSTRAINT pagos_en_linea_total_ck CHECK (total_centavos > 0),
      CONSTRAINT pagos_en_linea_periodo_ck CHECK (extract(day FROM periodo) = 1),
      CONSTRAINT pagos_en_linea_cargo_ck CHECK (estado <> 'pendiente' OR cargo_id IS NOT NULL),
      CONSTRAINT pagos_en_linea_ticket_ck CHECK (estado <> 'aplicado' OR ticket_id IS NOT NULL),
      CONSTRAINT pagos_en_linea_reembolso_ck CHECK (reembolso_intentos >= 0),
      CONSTRAINT pagos_en_linea_comision_ck CHECK (comision_centavos IS NULL OR comision_centavos >= 0))`);
    // Un pago abierto por titular y uno por casa (cobro por casa, spec 008): dos residentes de la misma casa no pagan la cuota a la vez.
    await q.query(`CREATE UNIQUE INDEX IF NOT EXISTS pagos_en_linea_abierto_titular_uq ON pagos_en_linea (titular_id) WHERE ${ABIERTOS}`);
    await q.query(`CREATE UNIQUE INDEX IF NOT EXISTS pagos_en_linea_abierto_unidad_uq ON pagos_en_linea (unidad_id) WHERE ${ABIERTOS} AND unidad_id IS NOT NULL`);
    // Los límites por cuenta (Q11) cuentan los intentos de la última hora y del último día.
    await q.query('CREATE INDEX IF NOT EXISTS pagos_en_linea_cuenta ON pagos_en_linea (creado_por_cuenta, creado_en)');

    await q.query(`CREATE OR REPLACE FUNCTION pagos_en_linea_congelado() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP <> 'UPDATE' THEN
          RAISE EXCEPTION 'Un pago en línea no se borra' USING ERRCODE = '42501';
        END IF;
        IF NEW.id IS DISTINCT FROM OLD.id OR NEW.empresa_id IS DISTINCT FROM OLD.empresa_id OR NEW.privada_id IS DISTINCT FROM OLD.privada_id
          OR NEW.titular_id IS DISTINCT FROM OLD.titular_id OR NEW.unidad_id IS DISTINCT FROM OLD.unidad_id
          OR NEW.creado_por_cuenta IS DISTINCT FROM OLD.creado_por_cuenta OR NEW.llave IS DISTINCT FROM OLD.llave
          OR NEW.borrador IS DISTINCT FROM OLD.borrador OR NEW.total_centavos IS DISTINCT FROM OLD.total_centavos
          OR NEW.periodo IS DISTINCT FROM OLD.periodo OR NEW.proveedor IS DISTINCT FROM OLD.proveedor OR NEW.creado_en IS DISTINCT FROM OLD.creado_en
          OR (OLD.cargo_id IS NOT NULL AND NEW.cargo_id IS DISTINCT FROM OLD.cargo_id) THEN
          RAISE EXCEPTION 'Lo congelado de un pago en línea no cambia' USING ERRCODE = '42501';
        END IF;
        RETURN NEW;
      END $$`);
    await q.query('DROP TRIGGER IF EXISTS pagos_en_linea_congelado ON pagos_en_linea');
    await q.query('CREATE TRIGGER pagos_en_linea_congelado BEFORE UPDATE OR DELETE ON pagos_en_linea FOR EACH ROW EXECUTE FUNCTION pagos_en_linea_congelado()');
    await q.query('DROP TRIGGER IF EXISTS pagos_en_linea_congelado_truncate ON pagos_en_linea');
    await q.query('CREATE TRIGGER pagos_en_linea_congelado_truncate BEFORE TRUNCATE ON pagos_en_linea FOR EACH STATEMENT EXECUTE FUNCTION pagos_en_linea_congelado()');

    await q.query('ALTER TABLE pagos_en_linea ENABLE ROW LEVEL SECURITY');
    await q.query('ALTER TABLE pagos_en_linea FORCE ROW LEVEL SECURITY');
    await q.query('DROP POLICY IF EXISTS aislamiento ON pagos_en_linea');
    // Leer: la privada (el panel con `pago.ver` en la T-4; el residente, con su restrictiva). Escribir: solo la pasarela; con otro rol el
    // WITH CHECK falla con 42501 (también en UPDATE, porque USING deja ver la fila).
    await q.query(`CREATE POLICY aislamiento ON pagos_en_linea TO keyloop_app USING (${OPERATIVA}) WITH CHECK (${OPERATIVA} AND app_es_pasarela())`);
    for (const p of ['select', 'insert', 'update', 'delete']) await q.query(`DROP POLICY IF EXISTS residente_${p} ON pagos_en_linea`);
    await q.query(`CREATE POLICY residente_select ON pagos_en_linea AS RESTRICTIVE FOR SELECT TO keyloop_app USING (${SOLO_EL_SUYO})`);
    await q.query(`CREATE POLICY residente_insert ON pagos_en_linea AS RESTRICTIVE FOR INSERT TO keyloop_app WITH CHECK (${NADA})`);
    await q.query(`CREATE POLICY residente_update ON pagos_en_linea AS RESTRICTIVE FOR UPDATE TO keyloop_app USING (${NADA}) WITH CHECK (${NADA})`);
    await q.query(`CREATE POLICY residente_delete ON pagos_en_linea AS RESTRICTIVE FOR DELETE TO keyloop_app USING (${NADA})`);
    await q.query('GRANT SELECT, INSERT, UPDATE ON pagos_en_linea TO keyloop_app');

    // R2: lo que firma la pasarela solo lo escribe la pasarela (un bug del panel no puede hacerse pasar por ella).
    for (const t of ['tickets', 'bitacora']) {
      await q.query(`DROP POLICY IF EXISTS pasarela_insert ON ${t}`);
      await q.query(`CREATE POLICY pasarela_insert ON ${t} AS RESTRICTIVE FOR INSERT TO keyloop_app WITH CHECK (${PASARELA})`);
    }
  }

  /** Falla con 55000 si ya hay pagos en línea: son comprobantes de dinero cobrado o por cobrar. */
  public async down(q: QueryRunner): Promise<void> {
    // Con FORCE el dueño no ve filas: se quita para comprobar, en el mismo DO (si falla, se revierte con él).
    await q.query(`DO $$ BEGIN
      IF to_regclass('pagos_en_linea') IS NOT NULL THEN
        EXECUTE 'ALTER TABLE pagos_en_linea NO FORCE ROW LEVEL SECURITY';
        IF EXISTS (SELECT 1 FROM pagos_en_linea) THEN
          RAISE EXCEPTION 'Hay pagos en línea: no se revierte la migración de pagos en línea' USING ERRCODE = '55000';
        END IF;
      END IF;
    END $$`);
    for (const t of ['tickets', 'bitacora']) await q.query(`DROP POLICY IF EXISTS pasarela_insert ON ${t}`);
    // Las políticas, índices, CHECKs, triggers y GRANT se van con la tabla.
    await q.query('DROP TABLE IF EXISTS pagos_en_linea');
    await q.query('DROP FUNCTION IF EXISTS pagos_en_linea_congelado()');
    await q.query('ALTER TABLE privadas DROP COLUMN IF EXISTS pagos_en_linea_activo');
    await q.query('DROP FUNCTION IF EXISTS app_es_pasarela()');
  }
}
