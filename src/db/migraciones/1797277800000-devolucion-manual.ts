import { MigrationInterface, QueryRunner } from 'typeorm';
import { comoAcceso, definer } from '../sql-residente';

/**
 * Spec 025, T-3 (ADR 0008 §6; Q-4 de los mockups): la devolución manual de SPEI. Openpay no devuelve SPEI, así que todo dinero SPEI que no
 * se aplica lo devuelve a mano la oficina: pide la CLABE por teléfono (no se guarda) y registra la transferencia con su clave de rastreo.
 * Escrita a mano e idempotente.
 * - `pagos_en_linea.recibido_centavos`: lo que llegó (el `amount` del cargo SPEI al confirmarlo); con `MONTO_DISTINTO` es lo que se devuelve.
 *   Se rellena de la alerta `MONTO_DISTINTO`/`CARGO_DISTINTO` (`detalle.cobradoCentavos`) de los SPEI que ya la tenían.
 * - `pagos_en_linea.clave_rastreo` y `devuelto_por`: la devolución manual de un SPEI `por_reembolsar` (pasa a `reembolsado`; la hora es
 *   `reembolsado_en`). Una vez fijadas no cambian (trigger `pagos_en_linea_congelado`); `recibido_centavos` tampoco.
 * - `pagos_en_linea_alertas`: el tipo `DEVOLUCION_MANUAL` (sustituye a `REEMBOLSO_FALLIDO`/`spei_manual` de la T-2).
 * - `pagos_en_linea_devoluciones.forma` (`openpay`|`manual`): la decide la base al insertar por el medio del pago (trigger
 *   `pagos_en_linea_devoluciones_forma`, también con una api anterior que no la manda: un cargo SPEI nunca llega al `/refund`), y no cambia.
 *   `clave_rastreo` y `registrada_por`: solo en una `manual` `hecha` (la registra la oficina). `pagos_devoluciones_por_hacer()` ya no da las
 *   `manual`: el barrido nunca las ve.
 * - GRANT por columnas: `keyloop_app` escribe las columnas nuevas; `keyloop_acceso` lee `forma`.
 * `down` se niega (55000) si ya hay devoluciones manuales o alertas `DEVOLUCION_MANUAL`: son comprobantes de dinero devuelto o por devolver.
 */
const P = 'pagos_en_linea';
const D = 'pagos_en_linea_devoluciones';
const A = 'pagos_en_linea_alertas';
const POR_HACER = 'pagos_devoluciones_por_hacer()';
const CLAVE = `'^[A-Za-z0-9]{1,30}$'`;
const TIPOS = ['MONTO_DISTINTO', 'CARGO_DISTINTO', 'REEMBOLSO_FALLIDO', 'REEMBOLSADO_FUERA', 'CONTRACARGO', 'SIN_CONCILIAR', 'ATORADO', 'TICKET_ANULADO'];
const SPEI = ['spei_clabe', 'spei_banco', 'spei_referencia', 'spei_convenio'];
const UNA_VEZ = ['recibido_centavos', 'clave_rastreo', 'devuelto_por'];

/** El cuerpo de `pagos_en_linea_congelado` (el de `1797277600000-pagos-spei`); `manual` agrega las columnas de esta migración. */
function congelado(manual: boolean): string {
  const fijas = [...SPEI, ...(manual ? UNA_VEZ : [])];
  return `CREATE OR REPLACE FUNCTION pagos_en_linea_congelado() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP <> 'UPDATE' THEN
          RAISE EXCEPTION 'Un pago en línea no se borra' USING ERRCODE = '42501';
        END IF;
        IF NEW.id IS DISTINCT FROM OLD.id OR NEW.empresa_id IS DISTINCT FROM OLD.empresa_id OR NEW.privada_id IS DISTINCT FROM OLD.privada_id
          OR NEW.titular_id IS DISTINCT FROM OLD.titular_id OR NEW.unidad_id IS DISTINCT FROM OLD.unidad_id
          OR NEW.creado_por_cuenta IS DISTINCT FROM OLD.creado_por_cuenta OR NEW.llave IS DISTINCT FROM OLD.llave
          OR NEW.borrador IS DISTINCT FROM OLD.borrador OR NEW.total_centavos IS DISTINCT FROM OLD.total_centavos
          OR NEW.periodo IS DISTINCT FROM OLD.periodo OR NEW.proveedor IS DISTINCT FROM OLD.proveedor OR NEW.creado_en IS DISTINCT FROM OLD.creado_en
          OR (OLD.cargo_id IS NOT NULL AND NEW.cargo_id IS DISTINCT FROM OLD.cargo_id)
          OR NEW.medio IS DISTINCT FROM OLD.medio OR NEW.cargo_servicio_centavos IS DISTINCT FROM OLD.cargo_servicio_centavos
          OR NEW.desglose IS DISTINCT FROM OLD.desglose
          ${fijas.map((c) => `OR (OLD.${c} IS NOT NULL AND NEW.${c} IS DISTINCT FROM OLD.${c})`).join('\n          ')} THEN
          RAISE EXCEPTION 'Lo congelado de un pago en línea no cambia' USING ERRCODE = '42501';
        END IF;
        RETURN NEW;
      END $$`;
}

/** El cuerpo de `pagos_en_linea_devoluciones_fija` (el de `1797277400000-devoluciones-en-linea`); `manual` congela también `forma`. */
function fija(manual: boolean): string {
  return `CREATE OR REPLACE FUNCTION ${D}_fija() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP <> 'UPDATE' THEN
          RAISE EXCEPTION 'Una devolución a la tarjeta no se borra' USING ERRCODE = '42501';
        END IF;
        IF OLD.estado <> 'pendiente' THEN
          RAISE EXCEPTION 'La devolución a la tarjeta ya terminó' USING ERRCODE = '42501';
        END IF;
        IF NEW.id IS DISTINCT FROM OLD.id OR NEW.empresa_id IS DISTINCT FROM OLD.empresa_id OR NEW.privada_id IS DISTINCT FROM OLD.privada_id
          OR NEW.solicitud_id IS DISTINCT FROM OLD.solicitud_id OR NEW.pago_id IS DISTINCT FROM OLD.pago_id OR NEW.ticket_id IS DISTINCT FROM OLD.ticket_id
          OR NEW.monto_centavos IS DISTINCT FROM OLD.monto_centavos OR NEW.sugerido_centavos IS DISTINCT FROM OLD.sugerido_centavos
          OR NEW.solicitado_por IS DISTINCT FROM OLD.solicitado_por OR NEW.autorizo_por IS DISTINCT FROM OLD.autorizo_por
          OR NEW.creado_en IS DISTINCT FROM OLD.creado_en${manual ? ' OR NEW.forma IS DISTINCT FROM OLD.forma' : ''} THEN
          RAISE EXCEPTION 'Lo congelado de una devolución a la tarjeta no cambia' USING ERRCODE = '42501';
        END IF;
        RETURN NEW;
      END $$`;
}

/**
 * `pagos_devoluciones_por_hacer()`; `manual` deja fuera las devoluciones manuales y, por si acaso, toda devolución de un pago que no sea
 * con tarjeta (el barrido nunca manda `/refund` por un SPEI, aunque una fila vieja diga `openpay`).
 */
function porHacer(manual: boolean): string {
  return `CREATE OR REPLACE FUNCTION pagos_devoluciones_por_hacer()
        RETURNS TABLE (devolucion_id uuid, pago_id uuid, empresa_id uuid, privada_id uuid) STABLE ${definer} AS $$
        BEGIN
          RETURN QUERY SELECT d.id, d.pago_id, d.empresa_id, d.privada_id FROM pagos_en_linea_devoluciones d
            WHERE d.estado = 'pendiente'${manual ? ` AND d.forma = 'openpay'
              AND NOT EXISTS (SELECT 1 FROM pagos_en_linea p WHERE p.id = d.pago_id AND p.medio <> 'tarjeta')` : ''} ORDER BY d.creado_en, d.id;
        END $$`;
}

const tipos = (lista: string[]) => `CHECK (tipo IN (${lista.map((t) => `'${t}'`).join(', ')}))`;

export class DevolucionManual1797277800000 implements MigrationInterface {
  name = 'DevolucionManual1797277800000';

  public async up(q: QueryRunner): Promise<void> {
    // --- pagos_en_linea ---
    await q.query(`ALTER TABLE ${P} ADD COLUMN IF NOT EXISTS recibido_centavos bigint, ADD COLUMN IF NOT EXISTS clave_rastreo text,
      ADD COLUMN IF NOT EXISTS devuelto_por uuid`);
    for (const c of ['recibido', 'clave_rastreo', 'devuelto_por']) await q.query(`ALTER TABLE ${P} DROP CONSTRAINT IF EXISTS ${P}_${c}_ck`);
    await q.query(`ALTER TABLE ${P} DROP CONSTRAINT IF EXISTS ${P}_devuelto_por_fk`);
    await q.query(`ALTER TABLE ${P} ADD CONSTRAINT ${P}_recibido_ck CHECK (recibido_centavos IS NULL OR recibido_centavos > 0)`);
    // Solo un SPEI ya devuelto lleva clave de rastreo (y quién la registró).
    await q.query(`ALTER TABLE ${P} ADD CONSTRAINT ${P}_clave_rastreo_ck
      CHECK (clave_rastreo IS NULL OR (clave_rastreo ~ ${CLAVE} AND medio = 'spei' AND estado = 'reembolsado'))`);
    await q.query(`ALTER TABLE ${P} ADD CONSTRAINT ${P}_devuelto_por_ck CHECK ((clave_rastreo IS NULL) = (devuelto_por IS NULL))`);
    await q.query(`ALTER TABLE ${P} ADD CONSTRAINT ${P}_devuelto_por_fk FOREIGN KEY (empresa_id, devuelto_por) REFERENCES usuarios (empresa_id, id)`);
    await q.query(congelado(true));
    await q.query(`GRANT UPDATE (${UNA_VEZ.join(', ')}) ON ${P} TO keyloop_app`);

    // Lo que llegó de los SPEI que ya tienen su alerta de monto o cargo distinto (lo demás llegó por el importe exacto). Con FORCE el dueño
    // no ve filas: se quita solo para el relleno, en el mismo DO (si falla, se revierte con él).
    await q.query(`DO $$ BEGIN
      EXECUTE 'ALTER TABLE ${P} NO FORCE ROW LEVEL SECURITY';
      EXECUTE 'ALTER TABLE ${A} NO FORCE ROW LEVEL SECURITY';
      UPDATE ${P} p SET recibido_centavos = (a.detalle->>'cobradoCentavos')::bigint
        FROM ${A} a
       WHERE a.pago_id = p.id AND a.tipo IN ('MONTO_DISTINTO', 'CARGO_DISTINTO') AND a.variante = '' AND p.medio = 'spei'
         AND p.recibido_centavos IS NULL AND (a.detalle->>'cobradoCentavos') ~ '^[1-9][0-9]{0,15}$';
      EXECUTE 'ALTER TABLE ${P} FORCE ROW LEVEL SECURITY';
      EXECUTE 'ALTER TABLE ${A} FORCE ROW LEVEL SECURITY';
    END $$`);

    // --- alertas ---
    await q.query(`ALTER TABLE ${A} DROP CONSTRAINT IF EXISTS ${A}_tipo_ck`);
    await q.query(`ALTER TABLE ${A} ADD CONSTRAINT ${A}_tipo_ck ${tipos([...TIPOS, 'DEVOLUCION_MANUAL'])}`);

    // --- devoluciones ---
    await q.query(`ALTER TABLE ${D} ADD COLUMN IF NOT EXISTS forma text NOT NULL DEFAULT 'openpay', ADD COLUMN IF NOT EXISTS clave_rastreo text,
      ADD COLUMN IF NOT EXISTS registrada_por uuid`);
    for (const c of ['forma', 'manual', 'clave_rastreo', 'registrada_por']) await q.query(`ALTER TABLE ${D} DROP CONSTRAINT IF EXISTS ${D}_${c}_ck`);
    await q.query(`ALTER TABLE ${D} DROP CONSTRAINT IF EXISTS ${D}_registrada_por_fk`);
    await q.query(`ALTER TABLE ${D} ADD CONSTRAINT ${D}_forma_ck CHECK (forma IN ('openpay', 'manual'))`);
    // Una manual nunca pasa por Openpay: ni `/refund`, ni intentos, ni retenida.
    await q.query(`ALTER TABLE ${D} ADD CONSTRAINT ${D}_manual_ck CHECK (forma = 'openpay' OR (estado <> 'retenida' AND reembolso_id IS NULL AND intentos = 0))`);
    await q.query(`ALTER TABLE ${D} ADD CONSTRAINT ${D}_clave_rastreo_ck
      CHECK ((clave_rastreo IS NOT NULL) = (forma = 'manual' AND estado = 'hecha') AND (clave_rastreo IS NULL OR clave_rastreo ~ ${CLAVE}))`);
    await q.query(`ALTER TABLE ${D} ADD CONSTRAINT ${D}_registrada_por_ck CHECK ((clave_rastreo IS NULL) = (registrada_por IS NULL))`);
    await q.query(`ALTER TABLE ${D} ADD CONSTRAINT ${D}_registrada_por_fk FOREIGN KEY (empresa_id, registrada_por) REFERENCES usuarios (empresa_id, id)`);
    // La forma sale del medio del pago, no de quien inserta (una api anterior no la manda).
    await q.query(`CREATE OR REPLACE FUNCTION ${D}_forma() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        -- Falla cerrado: solo un pago con tarjeta va a Openpay; cualquier otro medio (o uno que no se encuentre) es manual.
        NEW.forma := CASE (SELECT p.medio FROM pagos_en_linea p WHERE p.id = NEW.pago_id) WHEN 'tarjeta' THEN 'openpay' ELSE 'manual' END;
        RETURN NEW;
      END $$`);
    await q.query(`DROP TRIGGER IF EXISTS ${D}_forma ON ${D}`);
    await q.query(`CREATE TRIGGER ${D}_forma BEFORE INSERT ON ${D} FOR EACH ROW EXECUTE FUNCTION ${D}_forma()`);
    // Las devoluciones por suspensión de SPEI que ya estaban pendientes (de una api anterior, como `openpay`): las que nunca fueron a
    // Openpay pasan a `manual` con su alerta `DEVOLUCION_MANUAL`; las que ya lo intentaron se quedan y llevan una `REEMBOLSO_FALLIDO` para
    // que la oficina las vea (el barrido ya no las toma: `por_hacer` excluye SPEI por medio). Con el `_fija` anterior (sin `forma`), que
    // en una segunda corrida ya no deja cambiar `forma` (y no hay filas que cambiar). Con FORCE el dueño no ve filas: se quita en el DO.
    await q.query(fija(false));
    await q.query(`DO $$ BEGIN
      EXECUTE 'ALTER TABLE ${P} NO FORCE ROW LEVEL SECURITY';
      EXECUTE 'ALTER TABLE ${D} NO FORCE ROW LEVEL SECURITY';
      EXECUTE 'ALTER TABLE ${A} NO FORCE ROW LEVEL SECURITY';
      WITH movidas AS (
        UPDATE ${D} d SET forma = 'manual', actualizado_en = now()
          FROM ${P} p
         WHERE p.id = d.pago_id AND p.medio <> 'tarjeta' AND d.forma = 'openpay' AND d.estado = 'pendiente' AND d.intentos = 0 AND d.reembolso_id IS NULL
        RETURNING d.id, d.empresa_id, d.privada_id, d.pago_id, d.solicitud_id, d.ticket_id, d.monto_centavos)
      INSERT INTO ${A} (empresa_id, privada_id, pago_id, tipo, variante, detalle)
        SELECT empresa_id, privada_id, pago_id, 'DEVOLUCION_MANUAL', 'devolucion:' || id,
               jsonb_build_object('devolucionId', id, 'solicitudId', solicitud_id, 'ticketId', ticket_id, 'motivo', 'SUSPENSION', 'aDevolverCentavos', monto_centavos)
          FROM movidas
        ON CONFLICT (pago_id, tipo, variante) DO NOTHING;
      INSERT INTO ${A} (empresa_id, privada_id, pago_id, tipo, variante, detalle)
        SELECT d.empresa_id, d.privada_id, d.pago_id, 'REEMBOLSO_FALLIDO', 'devolucion:' || d.id,
               jsonb_build_object('devolucionId', d.id, 'motivo', 'SPEI_NO_SE_DEVUELVE_POR_OPENPAY', 'intentos', d.intentos, 'reembolsoId', d.reembolso_id,
                                  'aDevolverCentavos', d.monto_centavos)
          FROM ${D} d JOIN ${P} p ON p.id = d.pago_id
         WHERE p.medio <> 'tarjeta' AND d.forma = 'openpay' AND d.estado = 'pendiente'
        ON CONFLICT (pago_id, tipo, variante) DO NOTHING;
      EXECUTE 'ALTER TABLE ${P} FORCE ROW LEVEL SECURITY';
      EXECUTE 'ALTER TABLE ${D} FORCE ROW LEVEL SECURITY';
      EXECUTE 'ALTER TABLE ${A} FORCE ROW LEVEL SECURITY';
    END $$`);
    await q.query(fija(true));
    await q.query(`GRANT UPDATE (clave_rastreo, registrada_por) ON ${D} TO keyloop_app`);
    await q.query(`GRANT SELECT (forma) ON ${D} TO keyloop_acceso`);
    await comoAcceso(q, async () => {
      await q.query(porHacer(true));
    });
    await q.query(`REVOKE ALL ON FUNCTION ${POR_HACER} FROM PUBLIC`);
    await q.query(`GRANT EXECUTE ON FUNCTION ${POR_HACER} TO keyloop_app`);
  }

  /** Falla con 55000 si ya hay devoluciones manuales (de pagos o por suspensión) o alertas `DEVOLUCION_MANUAL`. */
  public async down(q: QueryRunner): Promise<void> {
    // Con FORCE el dueño no ve filas: se quita para comprobar y se restituye en el mismo DO (si falla, se revierte con él).
    await q.query(`DO $$ BEGIN
      EXECUTE 'ALTER TABLE ${P} NO FORCE ROW LEVEL SECURITY';
      EXECUTE 'ALTER TABLE ${D} NO FORCE ROW LEVEL SECURITY';
      EXECUTE 'ALTER TABLE ${A} NO FORCE ROW LEVEL SECURITY';
      IF EXISTS (SELECT 1 FROM ${P} WHERE clave_rastreo IS NOT NULL) OR EXISTS (SELECT 1 FROM ${D} WHERE forma = 'manual')
         OR EXISTS (SELECT 1 FROM ${A} WHERE tipo = 'DEVOLUCION_MANUAL') THEN
        RAISE EXCEPTION 'Hay devoluciones manuales de SPEI: no se revierte la migración de la devolución manual' USING ERRCODE = '55000';
      END IF;
      EXECUTE 'ALTER TABLE ${P} FORCE ROW LEVEL SECURITY';
      EXECUTE 'ALTER TABLE ${D} FORCE ROW LEVEL SECURITY';
      EXECUTE 'ALTER TABLE ${A} FORCE ROW LEVEL SECURITY';
    END $$`);

    await comoAcceso(q, async () => {
      await q.query(porHacer(false));
    });
    await q.query(`REVOKE ALL ON FUNCTION ${POR_HACER} FROM PUBLIC`);
    await q.query(`GRANT EXECUTE ON FUNCTION ${POR_HACER} TO keyloop_app`);
    // Los triggers primero: sus versiones anteriores ya no mencionan las columnas que se van.
    await q.query(fija(false));
    await q.query(`DROP TRIGGER IF EXISTS ${D}_forma ON ${D}`);
    await q.query(`DROP FUNCTION IF EXISTS ${D}_forma()`);
    await q.query(congelado(false));
    // Los CHECKs, la FK y los GRANT por columna se van con las columnas.
    await q.query(`ALTER TABLE ${D} DROP CONSTRAINT IF EXISTS ${D}_registrada_por_fk, DROP COLUMN IF EXISTS forma, DROP COLUMN IF EXISTS clave_rastreo, DROP COLUMN IF EXISTS registrada_por`);
    await q.query(`ALTER TABLE ${A} DROP CONSTRAINT IF EXISTS ${A}_tipo_ck`);
    await q.query(`ALTER TABLE ${A} ADD CONSTRAINT ${A}_tipo_ck ${tipos(TIPOS)}`);
    await q.query(`ALTER TABLE ${P} DROP CONSTRAINT IF EXISTS ${P}_devuelto_por_fk, DROP COLUMN IF EXISTS recibido_centavos, DROP COLUMN IF EXISTS clave_rastreo,
      DROP COLUMN IF EXISTS devuelto_por`);
  }
}
