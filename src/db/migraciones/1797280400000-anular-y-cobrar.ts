import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * «Anular y cobrar de nuevo» (spec 052): anula el ticket y cobra el que lo sustituye en una sola operación, sin solicitud ni autorización.
 * Aditiva e idempotente:
 * - `tickets.anulacion_sin_autorizacion`: la marca de esos anulados. Solo en un anulado y sin quien autorizó
 *   (`tickets_anulacion_sin_autorizacion_ck`). Los de antes quedan en falso.
 * - `tickets_conserva_cobro_ck` admite también un pago en línea anulado así: su cobro se conserva (no vuelve por Openpay) y la diferencia sale
 *   en efectivo o transferencia.
 * - Índice parcial para la sección del corte y del reporte (por día en que se anuló).
 * Sin datos que migrar: el sistema aún no está en uso real, y el plazo de 24 horas para cobrar de nuevo vive en la API (`PLAZO_SUSTITUCION_HORAS`).
 * `down` falla con 55000 si ya hay anulaciones de estas: perdería cuál se hizo sin autorización.
 */
export class AnularYCobrar1797280400000 implements MigrationInterface {
  name = 'AnularYCobrar1797280400000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query('ALTER TABLE tickets ADD COLUMN IF NOT EXISTS anulacion_sin_autorizacion boolean NOT NULL DEFAULT false');
    for (const c of ['tickets_anulacion_sin_autorizacion_ck', 'tickets_conserva_cobro_ck']) await q.query(`ALTER TABLE tickets DROP CONSTRAINT IF EXISTS ${c}`);
    await q.query("ALTER TABLE tickets ADD CONSTRAINT tickets_anulacion_sin_autorizacion_ck CHECK (NOT anulacion_sin_autorizacion OR (estado = 'anulado' AND anulado_autorizo_por IS NULL))");
    await q.query("ALTER TABLE tickets ADD CONSTRAINT tickets_conserva_cobro_ck CHECK (NOT conserva_cobro OR (estado = 'anulado' AND (metodo <> 'en_linea' OR anulacion_sin_autorizacion)))");
    await q.query('CREATE INDEX IF NOT EXISTS tickets_sin_autorizacion ON tickets (privada_id, anulado_en) WHERE anulacion_sin_autorizacion');
  }

  public async down(q: QueryRunner): Promise<void> {
    // Con FORCE el dueño no ve filas: se quita para comprobar, en el mismo DO (si falla, se revierte con él).
    await q.query(`DO $$ DECLARE hay boolean; BEGIN
      IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'tickets' AND column_name = 'anulacion_sin_autorizacion') THEN
        EXECUTE 'ALTER TABLE tickets NO FORCE ROW LEVEL SECURITY';
        EXECUTE 'SELECT EXISTS (SELECT 1 FROM tickets WHERE anulacion_sin_autorizacion)' INTO hay;
        IF hay THEN
          RAISE EXCEPTION 'Hay tickets anulados sin autorización: no se revierte la migración' USING ERRCODE = '55000';
        END IF;
        EXECUTE 'ALTER TABLE tickets FORCE ROW LEVEL SECURITY';
      END IF;
    END $$`);
    await q.query('DROP INDEX IF EXISTS tickets_sin_autorizacion');
    for (const c of ['tickets_conserva_cobro_ck', 'tickets_anulacion_sin_autorizacion_ck']) await q.query(`ALTER TABLE tickets DROP CONSTRAINT IF EXISTS ${c}`);
    await q.query("ALTER TABLE tickets ADD CONSTRAINT tickets_conserva_cobro_ck CHECK (NOT conserva_cobro OR (estado = 'anulado' AND metodo <> 'en_linea'))");
    await q.query('ALTER TABLE tickets DROP COLUMN IF EXISTS anulacion_sin_autorizacion');
  }
}
