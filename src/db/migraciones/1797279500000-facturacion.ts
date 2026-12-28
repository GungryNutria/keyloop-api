import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Datos de facturación y solicitud de factura (spec 044). Las tablas y sus RLS ya existían sin uso; idempotente:
 * - `datos_fiscales`: un solo juego activo por titular.
 * - `solicitudes_factura`: estados pendiente, hecha (era `emitida`), rechazada, cancelada y por_cancelar; `motivo_rechazo`; quien la atendió queda en
 *   `gestionada_por` y `gestionada_en`. Un folio fiscal no se repite en la empresa. Índice de la bandeja.
 * - `tickets`: pedir factura exige los datos congelados y nunca va en un pago en línea.
 * `down` falla con 55000 si ya hay tickets con factura o solicitudes: perdería lo pedido.
 */
export class Facturacion1797279500000 implements MigrationInterface {
  name = 'Facturacion1797279500000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query('CREATE UNIQUE INDEX IF NOT EXISTS datos_fiscales_activo_uq ON datos_fiscales (titular_id) WHERE activo');

    await q.query('ALTER TABLE solicitudes_factura ADD COLUMN IF NOT EXISTS motivo_rechazo text NULL');
    await q.query('ALTER TABLE solicitudes_factura ADD COLUMN IF NOT EXISTS gestionada_en timestamptz NULL');
    for (const c of ['solicitudes_factura_estado_ck', 'solicitudes_factura_atendida_ck']) await q.query(`ALTER TABLE solicitudes_factura DROP CONSTRAINT IF EXISTS ${c}`);
    // Con FORCE el dueño no ve filas: se quita para convertir las que hubiera.
    await q.query('ALTER TABLE solicitudes_factura NO FORCE ROW LEVEL SECURITY');
    await q.query("UPDATE solicitudes_factura SET estado = 'hecha' WHERE estado = 'emitida'");
    await q.query('ALTER TABLE solicitudes_factura FORCE ROW LEVEL SECURITY');
    await q.query("ALTER TABLE solicitudes_factura ADD CONSTRAINT solicitudes_factura_estado_ck CHECK (estado IN ('pendiente', 'hecha', 'rechazada', 'cancelada', 'por_cancelar'))");
    await q.query(`ALTER TABLE solicitudes_factura ADD CONSTRAINT solicitudes_factura_atendida_ck CHECK (
      (estado NOT IN ('hecha', 'por_cancelar') OR folio_fiscal IS NOT NULL) AND (estado <> 'rechazada' OR motivo_rechazo IS NOT NULL))`);
    await q.query('CREATE UNIQUE INDEX IF NOT EXISTS solicitudes_factura_folio_uq ON solicitudes_factura (empresa_id, folio_fiscal) WHERE folio_fiscal IS NOT NULL');
    await q.query('CREATE INDEX IF NOT EXISTS solicitudes_factura_bandeja ON solicitudes_factura (privada_id, estado, creado_en)');

    await q.query('ALTER TABLE tickets DROP CONSTRAINT IF EXISTS tickets_factura_ck');
    await q.query("ALTER TABLE tickets ADD CONSTRAINT tickets_factura_ck CHECK (NOT requiere_factura OR (datos_fiscales IS NOT NULL AND metodo <> 'en_linea'))");
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DO $$ DECLARE hay boolean; BEGIN
      ALTER TABLE tickets NO FORCE ROW LEVEL SECURITY;
      ALTER TABLE solicitudes_factura NO FORCE ROW LEVEL SECURITY;
      SELECT EXISTS (SELECT 1 FROM tickets WHERE requiere_factura) OR EXISTS (SELECT 1 FROM solicitudes_factura) INTO hay;
      IF hay THEN
        RAISE EXCEPTION 'Hay tickets con factura: no se revierte la migración' USING ERRCODE = '55000';
      END IF;
      ALTER TABLE tickets FORCE ROW LEVEL SECURITY;
      ALTER TABLE solicitudes_factura FORCE ROW LEVEL SECURITY;
    END $$`);
    await q.query('ALTER TABLE tickets DROP CONSTRAINT IF EXISTS tickets_factura_ck');
    await q.query('DROP INDEX IF EXISTS solicitudes_factura_bandeja');
    await q.query('DROP INDEX IF EXISTS solicitudes_factura_folio_uq');
    for (const c of ['solicitudes_factura_estado_ck', 'solicitudes_factura_atendida_ck']) await q.query(`ALTER TABLE solicitudes_factura DROP CONSTRAINT IF EXISTS ${c}`);
    await q.query("ALTER TABLE solicitudes_factura ADD CONSTRAINT solicitudes_factura_estado_ck CHECK (estado IN ('pendiente', 'emitida', 'cancelada'))");
    await q.query('ALTER TABLE solicitudes_factura DROP COLUMN IF EXISTS gestionada_en');
    await q.query('ALTER TABLE solicitudes_factura DROP COLUMN IF EXISTS motivo_rechazo');
    await q.query('DROP INDEX IF EXISTS datos_fiscales_activo_uq');
  }
}
