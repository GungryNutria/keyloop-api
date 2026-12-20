import { MigrationInterface, QueryRunner } from 'typeorm';
import { comoAcceso, definer } from '../sql-residente';

/**
 * Spec 019, T-0 de devoluciones en línea (decisión del Chief del 2026-12-20): en la devolución por suspensión, lo pagado en línea vuelve a
 * la tarjeta por Openpay, nunca sale de la caja. Escrita a mano e idempotente; `down` se niega si ya hay devoluciones.
 * - `pagos_en_linea_devoluciones`: una devolución parcial a la tarjeta por solicitud y pago (`UNIQUE (solicitud_id, pago_id)`), con su
 *   monto (0 < monto ≤ sugerido: el tope por cargo al aprobar), quién la pidió y quién la autorizó (distintos) y el ticket del que sale (un
 *   ticket con devolución no se anula; FK compuesta a `pagos_en_linea (privada_id, id, ticket_id)`: es el ticket de ese pago). Estados `pendiente` → `hecha` (el barrido hizo el `/refund` o el GET ya lo reflejaba) o `retenida`
 *   (contracargo, algo en Openpay que no cuadra o un 2.º parcial fallido: se resuelve fuera del sistema; con su `motivo`, y solo ella). `hecha_en`
 *   es la hora en que keyloop confirmó la devolución (respuesta del `/refund` o el GET que ya la reflejaba), no la de Openpay. Nace `pendiente` al aprobar; el `/refund` lo hace el
 *   barrido (nunca dentro de la transacción de la aprobación, H6).
 * - Inmutable salvo lo que mueve el barrido (trigger, 42501 también para el dueño): lo congelado no cambia, una `hecha` o `retenida` ya no
 *   cambia, no se borra ni se trunca.
 * - RLS: `aislamiento` OPERATIVA para leer; para escribir, además el rol `pasarela` (como `pagos_en_linea`). Las 4 `residente_*` sin nada:
 *   el residente no la ve (Q2: el portal no la muestra por ahora). GRANT de `SELECT, INSERT` y `UPDATE` solo de las columnas que mueve el
 *   barrido.
 * - `pagos_devoluciones_por_hacer()` (SECURITY DEFINER de `keyloop_acceso`): las `pendiente` de todas las privadas, para el barrido (que
 *   no tiene privada).
 */
const T = 'pagos_en_linea_devoluciones';
const OPERATIVA = 'empresa_id = app_empresa() AND privada_id = ANY(app_privadas())';
const NADA = 'NOT app_es_residente()';
const POR_HACER = 'pagos_devoluciones_por_hacer()';
/** Lo que mueve el barrido (`PagosDb.marcarDevolucion`). */
const ESCRIBE_APP = 'estado, motivo, reembolso_id, intentos, error, estado_desde, hecha_en, actualizado_en';
/** Lo que lee `pagos_devoluciones_por_hacer`. */
const LEE_ACCESO = 'id, empresa_id, privada_id, pago_id, estado, creado_en';

export class DevolucionesEnLinea1797277400000 implements MigrationInterface {
  name = 'DevolucionesEnLinea1797277400000';

  public async up(q: QueryRunner): Promise<void> {
    // Review #96: el ticket de la devolución es el del pago (FK compuesta); `pagos_en_linea` necesita la llave (privada_id, id, ticket_id).
    await q.query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pagos_en_linea_ticket_uq') THEN
        ALTER TABLE pagos_en_linea ADD CONSTRAINT pagos_en_linea_ticket_uq UNIQUE (privada_id, id, ticket_id);
      END IF;
    END $$`);
    await q.query(`CREATE TABLE IF NOT EXISTS ${T} (
      id uuid NOT NULL DEFAULT gen_random_uuid(), empresa_id uuid NOT NULL, privada_id uuid NOT NULL, solicitud_id uuid NOT NULL,
      pago_id uuid NOT NULL, ticket_id uuid NOT NULL, monto_centavos bigint NOT NULL, sugerido_centavos bigint NOT NULL,
      estado text NOT NULL DEFAULT 'pendiente', motivo text, reembolso_id text, intentos integer NOT NULL DEFAULT 0, error text,
      solicitado_por uuid NOT NULL, autorizo_por uuid NOT NULL,
      creado_en timestamptz NOT NULL DEFAULT now(), estado_desde timestamptz NOT NULL DEFAULT now(), hecha_en timestamptz,
      actualizado_en timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT ${T}_pk PRIMARY KEY (id),
      CONSTRAINT ${T}_privada_id_uq UNIQUE (privada_id, id),
      CONSTRAINT ${T}_solicitud_pago_uq UNIQUE (solicitud_id, pago_id),
      CONSTRAINT ${T}_privada_fk FOREIGN KEY (empresa_id, privada_id) REFERENCES privadas (empresa_id, id),
      CONSTRAINT ${T}_solicitud_fk FOREIGN KEY (privada_id, solicitud_id) REFERENCES solicitudes (privada_id, id),
      CONSTRAINT ${T}_pago_fk FOREIGN KEY (privada_id, pago_id) REFERENCES pagos_en_linea (privada_id, id),
      CONSTRAINT ${T}_ticket_fk FOREIGN KEY (privada_id, ticket_id) REFERENCES tickets (privada_id, id),
      CONSTRAINT ${T}_pago_ticket_fk FOREIGN KEY (privada_id, pago_id, ticket_id) REFERENCES pagos_en_linea (privada_id, id, ticket_id),
      CONSTRAINT ${T}_solicitado_por_fk FOREIGN KEY (empresa_id, solicitado_por) REFERENCES usuarios (empresa_id, id),
      CONSTRAINT ${T}_autorizo_por_fk FOREIGN KEY (empresa_id, autorizo_por) REFERENCES usuarios (empresa_id, id),
      CONSTRAINT ${T}_estado_ck CHECK (estado IN ('pendiente', 'hecha', 'retenida')),
      CONSTRAINT ${T}_monto_ck CHECK (monto_centavos > 0 AND monto_centavos <= sugerido_centavos),
      CONSTRAINT ${T}_dos_personas_ck CHECK (autorizo_por <> solicitado_por),
      CONSTRAINT ${T}_intentos_ck CHECK (intentos >= 0),
      CONSTRAINT ${T}_hecha_ck CHECK ((estado = 'hecha') = (hecha_en IS NOT NULL)),
      CONSTRAINT ${T}_motivo_ck CHECK (motivo IS NULL OR length(motivo) <= 60),
      CONSTRAINT ${T}_retenida_ck CHECK ((estado = 'retenida') = (motivo IS NOT NULL)))`);
    // El barrido busca las pendientes; la anulación, el ticket; el reporte 012, las hechas por día.
    await q.query(`CREATE INDEX IF NOT EXISTS ${T}_pendientes ON ${T} (creado_en) WHERE estado = 'pendiente'`);
    await q.query(`CREATE INDEX IF NOT EXISTS ${T}_pago ON ${T} (pago_id)`);
    await q.query(`CREATE INDEX IF NOT EXISTS ${T}_ticket ON ${T} (ticket_id)`);
    await q.query(`CREATE INDEX IF NOT EXISTS ${T}_hecha ON ${T} (privada_id, hecha_en) WHERE estado = 'hecha'`);

    await q.query(`CREATE OR REPLACE FUNCTION ${T}_fija() RETURNS trigger LANGUAGE plpgsql AS $$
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
          OR NEW.creado_en IS DISTINCT FROM OLD.creado_en THEN
          RAISE EXCEPTION 'Lo congelado de una devolución a la tarjeta no cambia' USING ERRCODE = '42501';
        END IF;
        RETURN NEW;
      END $$`);
    await q.query(`DROP TRIGGER IF EXISTS ${T}_fija ON ${T}`);
    await q.query(`CREATE TRIGGER ${T}_fija BEFORE UPDATE OR DELETE ON ${T} FOR EACH ROW EXECUTE FUNCTION ${T}_fija()`);
    await q.query(`DROP TRIGGER IF EXISTS ${T}_fija_truncate ON ${T}`);
    await q.query(`CREATE TRIGGER ${T}_fija_truncate BEFORE TRUNCATE ON ${T} FOR EACH STATEMENT EXECUTE FUNCTION ${T}_fija()`);

    await q.query(`ALTER TABLE ${T} ENABLE ROW LEVEL SECURITY`);
    await q.query(`ALTER TABLE ${T} FORCE ROW LEVEL SECURITY`);
    await q.query(`DROP POLICY IF EXISTS aislamiento ON ${T}`);
    // Leer: la privada (bandeja, anulación, panel, reporte). Escribir: solo la pasarela (la aprobación entra a su rol para insertar).
    await q.query(`CREATE POLICY aislamiento ON ${T} TO keyloop_app USING (${OPERATIVA}) WITH CHECK (${OPERATIVA} AND app_es_pasarela())`);
    for (const p of ['select', 'insert', 'update', 'delete']) await q.query(`DROP POLICY IF EXISTS residente_${p} ON ${T}`);
    await q.query(`CREATE POLICY residente_select ON ${T} AS RESTRICTIVE FOR SELECT TO keyloop_app USING (${NADA})`);
    await q.query(`CREATE POLICY residente_insert ON ${T} AS RESTRICTIVE FOR INSERT TO keyloop_app WITH CHECK (${NADA})`);
    await q.query(`CREATE POLICY residente_update ON ${T} AS RESTRICTIVE FOR UPDATE TO keyloop_app USING (${NADA}) WITH CHECK (${NADA})`);
    await q.query(`CREATE POLICY residente_delete ON ${T} AS RESTRICTIVE FOR DELETE TO keyloop_app USING (${NADA})`);
    await q.query(`GRANT SELECT, INSERT ON ${T} TO keyloop_app`);
    await q.query(`GRANT UPDATE (${ESCRIBE_APP}) ON ${T} TO keyloop_app`);
    await q.query(`GRANT SELECT (${LEE_ACCESO}) ON ${T} TO keyloop_acceso`);
    await q.query(`DROP POLICY IF EXISTS acceso ON ${T}`);
    await q.query(`CREATE POLICY acceso ON ${T} FOR SELECT TO keyloop_acceso USING (true)`);

    await comoAcceso(q, async () => {
      await q.query(`DROP FUNCTION IF EXISTS ${POR_HACER}`);
      await q.query(`CREATE FUNCTION pagos_devoluciones_por_hacer()
        RETURNS TABLE (devolucion_id uuid, pago_id uuid, empresa_id uuid, privada_id uuid) STABLE ${definer} AS $$
        BEGIN
          RETURN QUERY SELECT d.id, d.pago_id, d.empresa_id, d.privada_id FROM pagos_en_linea_devoluciones d
            WHERE d.estado = 'pendiente' ORDER BY d.creado_en, d.id;
        END $$`);
    });
    await q.query(`REVOKE ALL ON FUNCTION ${POR_HACER} FROM PUBLIC`);
    await q.query(`GRANT EXECUTE ON FUNCTION ${POR_HACER} TO keyloop_app`);
  }

  /** Falla con 55000 si ya hay devoluciones: son comprobantes de dinero devuelto o por devolver. */
  public async down(q: QueryRunner): Promise<void> {
    // Con FORCE el dueño no ve filas: se quita para comprobar, en el mismo DO (si falla, se revierte con él).
    await q.query(`DO $$ BEGIN
      IF to_regclass('${T}') IS NOT NULL THEN
        EXECUTE 'ALTER TABLE ${T} NO FORCE ROW LEVEL SECURITY';
        IF EXISTS (SELECT 1 FROM ${T}) THEN
          RAISE EXCEPTION 'Hay devoluciones a la tarjeta: no se revierte la migración de devoluciones en línea' USING ERRCODE = '55000';
        END IF;
      END IF;
    END $$`);
    await comoAcceso(q, async () => {
      await q.query(`DROP FUNCTION IF EXISTS ${POR_HACER}`);
    });
    // Las políticas, índices, CHECKs, triggers y GRANT se van con la tabla.
    await q.query(`DROP TABLE IF EXISTS ${T}`);
    await q.query(`DROP FUNCTION IF EXISTS ${T}_fija()`);
    await q.query('ALTER TABLE pagos_en_linea DROP CONSTRAINT IF EXISTS pagos_en_linea_ticket_uq');
  }
}
