import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Anulación con devolución (spec 043). Aditiva e idempotente:
 * - `tickets.conserva_cobro`: el cobro de un anulado se queda en su día y la devolución sale el día en que se entrega. La ponen las
 *   anulaciones nuevas; los anulados de antes quedan en falso y se cuentan como hasta hoy. Nunca en un pago en línea (lo devuelve Openpay).
 * - `tickets.saldo_aplicado_centavos`: la parte del total que venía del ticket anulado al que sustituye; lo que entró es total − saldo.
 * - `solicitudes.devolucion_centavos` y `devolucion_metodo`: lo que pidió quien solicita la anulación (nulos en las de antes y en línea).
 * - Tabla `devoluciones_ticket`: el dinero que sale por un ticket anulado, al autorizar la anulación (`anulacion`) o al cobrar el que lo
 *   sustituye si costó menos (`sobrante`); a lo más una de cada una por ticket. Solo SELECT e INSERT: no se edita ni se borra. RLS como `reembolsos`.
 * `down` falla con 55000 si ya hay anulaciones de estas: perdería dinero registrado.
 */
export class AnulacionDevolucion1797279400000 implements MigrationInterface {
  name = 'AnulacionDevolucion1797279400000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query('ALTER TABLE tickets ADD COLUMN IF NOT EXISTS conserva_cobro boolean NOT NULL DEFAULT false');
    await q.query('ALTER TABLE tickets ADD COLUMN IF NOT EXISTS saldo_aplicado_centavos bigint NOT NULL DEFAULT 0');
    for (const c of ['tickets_conserva_cobro_ck', 'tickets_saldo_aplicado_ck']) await q.query(`ALTER TABLE tickets DROP CONSTRAINT IF EXISTS ${c}`);
    await q.query("ALTER TABLE tickets ADD CONSTRAINT tickets_conserva_cobro_ck CHECK (NOT conserva_cobro OR (estado = 'anulado' AND metodo <> 'en_linea'))");
    await q.query(`ALTER TABLE tickets ADD CONSTRAINT tickets_saldo_aplicado_ck CHECK (
      saldo_aplicado_centavos = 0 OR (saldo_aplicado_centavos > 0 AND saldo_aplicado_centavos <= total_centavos AND sustituye_ticket_id IS NOT NULL AND metodo <> 'en_linea'))`);
    // El corte lista los saldos que vencen en un día (anulado_en + 48 h).
    await q.query('CREATE INDEX IF NOT EXISTS tickets_conserva_anulado ON tickets (privada_id, anulado_en) WHERE conserva_cobro');

    await q.query('ALTER TABLE solicitudes ADD COLUMN IF NOT EXISTS devolucion_centavos bigint NULL');
    await q.query('ALTER TABLE solicitudes ADD COLUMN IF NOT EXISTS devolucion_metodo text NULL');
    await q.query('ALTER TABLE solicitudes DROP CONSTRAINT IF EXISTS solicitudes_devolucion_ck');
    await q.query(`ALTER TABLE solicitudes ADD CONSTRAINT solicitudes_devolucion_ck CHECK (
      (devolucion_centavos IS NULL AND devolucion_metodo IS NULL)
      OR (tipo = 'anulacion' AND devolucion_centavos = 0 AND devolucion_metodo IS NULL)
      OR (tipo = 'anulacion' AND devolucion_centavos > 0 AND devolucion_metodo IS NOT NULL AND devolucion_metodo IN ('efectivo', 'transferencia')))`);

    await q.query(`CREATE TABLE IF NOT EXISTS devoluciones_ticket (
      creado_en timestamptz NOT NULL DEFAULT now(), creado_por uuid, actualizado_en timestamptz NOT NULL DEFAULT now(), actualizado_por uuid,
      id uuid NOT NULL DEFAULT gen_random_uuid(), empresa_id uuid NOT NULL, privada_id uuid NOT NULL,
      ticket_id uuid NOT NULL, tipo text NOT NULL, solicitud_id uuid, ticket_nuevo_id uuid, monto_centavos bigint NOT NULL, metodo text NOT NULL,
      solicitado_por uuid NOT NULL, autorizo_por uuid NOT NULL,
      CONSTRAINT devoluciones_ticket_pk PRIMARY KEY (id),
      CONSTRAINT devoluciones_ticket_uq UNIQUE (ticket_id, tipo),
      CONSTRAINT devoluciones_ticket_privada_fk FOREIGN KEY (empresa_id, privada_id) REFERENCES privadas (empresa_id, id),
      CONSTRAINT devoluciones_ticket_ticket_fk FOREIGN KEY (privada_id, ticket_id) REFERENCES tickets (privada_id, id),
      CONSTRAINT devoluciones_ticket_nuevo_fk FOREIGN KEY (privada_id, ticket_nuevo_id) REFERENCES tickets (privada_id, id),
      CONSTRAINT devoluciones_ticket_solicitud_fk FOREIGN KEY (privada_id, solicitud_id) REFERENCES solicitudes (privada_id, id),
      CONSTRAINT devoluciones_ticket_solicitado_fk FOREIGN KEY (empresa_id, solicitado_por) REFERENCES usuarios (empresa_id, id),
      CONSTRAINT devoluciones_ticket_autorizo_fk FOREIGN KEY (empresa_id, autorizo_por) REFERENCES usuarios (empresa_id, id),
      CONSTRAINT devoluciones_ticket_monto_ck CHECK (monto_centavos > 0),
      CONSTRAINT devoluciones_ticket_metodo_ck CHECK (metodo IN ('efectivo', 'transferencia')),
      CONSTRAINT devoluciones_ticket_tipo_ck CHECK (
        (tipo = 'anulacion' AND solicitud_id IS NOT NULL AND ticket_nuevo_id IS NULL) OR (tipo = 'sobrante' AND solicitud_id IS NULL AND ticket_nuevo_id IS NOT NULL)))`);
    await q.query('CREATE INDEX IF NOT EXISTS devoluciones_ticket_creado ON devoluciones_ticket (privada_id, creado_en)');
    await q.query('GRANT SELECT, INSERT ON devoluciones_ticket TO keyloop_app');
    await q.query('ALTER TABLE devoluciones_ticket ENABLE ROW LEVEL SECURITY');
    await q.query('ALTER TABLE devoluciones_ticket FORCE ROW LEVEL SECURITY');
    const operativa = 'empresa_id = app_empresa() AND privada_id = ANY(app_privadas())';
    for (const p of ['aislamiento', 'residente_select', 'residente_insert', 'residente_update', 'residente_delete']) await q.query(`DROP POLICY IF EXISTS ${p} ON devoluciones_ticket`);
    await q.query(`CREATE POLICY aislamiento ON devoluciones_ticket TO keyloop_app USING (${operativa}) WITH CHECK (${operativa})`);
    // Igual que `reembolsos`: el residente no las ve ni las escribe.
    const nada = 'NOT app_es_residente()';
    await q.query(`CREATE POLICY residente_select ON devoluciones_ticket AS RESTRICTIVE FOR SELECT TO keyloop_app USING (${nada})`);
    await q.query(`CREATE POLICY residente_insert ON devoluciones_ticket AS RESTRICTIVE FOR INSERT TO keyloop_app WITH CHECK (${nada})`);
    await q.query(`CREATE POLICY residente_update ON devoluciones_ticket AS RESTRICTIVE FOR UPDATE TO keyloop_app USING (${nada}) WITH CHECK (${nada})`);
    await q.query(`CREATE POLICY residente_delete ON devoluciones_ticket AS RESTRICTIVE FOR DELETE TO keyloop_app USING (${nada})`);
  }

  public async down(q: QueryRunner): Promise<void> {
    // Con FORCE el dueño no ve filas: se quita para comprobar, en el mismo DO (si falla, se revierte con él).
    await q.query(`DO $$ DECLARE hay boolean; BEGIN
      IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'tickets' AND column_name = 'conserva_cobro') THEN
        EXECUTE 'ALTER TABLE tickets NO FORCE ROW LEVEL SECURITY';
        EXECUTE 'SELECT EXISTS (SELECT 1 FROM tickets WHERE conserva_cobro OR saldo_aplicado_centavos <> 0)' INTO hay;
        IF hay THEN
          RAISE EXCEPTION 'Hay anulaciones con devolución o saldo: no se revierte la migración' USING ERRCODE = '55000';
        END IF;
        EXECUTE 'ALTER TABLE tickets FORCE ROW LEVEL SECURITY';
      END IF;
    END $$`);
    await q.query('DROP TABLE IF EXISTS devoluciones_ticket');
    await q.query('ALTER TABLE solicitudes DROP CONSTRAINT IF EXISTS solicitudes_devolucion_ck');
    await q.query('ALTER TABLE solicitudes DROP COLUMN IF EXISTS devolucion_metodo');
    await q.query('ALTER TABLE solicitudes DROP COLUMN IF EXISTS devolucion_centavos');
    await q.query('DROP INDEX IF EXISTS tickets_conserva_anulado');
    for (const c of ['tickets_conserva_cobro_ck', 'tickets_saldo_aplicado_ck']) await q.query(`ALTER TABLE tickets DROP CONSTRAINT IF EXISTS ${c}`);
    await q.query('ALTER TABLE tickets DROP COLUMN IF EXISTS saldo_aplicado_centavos');
    await q.query('ALTER TABLE tickets DROP COLUMN IF EXISTS conserva_cobro');
  }
}
