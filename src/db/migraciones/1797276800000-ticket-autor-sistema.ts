import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Spec 020 F2, T-1: el ticket que cobra el sistema (la pasarela de pago en línea), sin cajero. Escrita a mano e idempotente.
 * - `tickets.autor_sistema` (solo `'pasarela'`) y `cajero_id` nullable, con `tickets_autor_ck`: exactamente uno de los dos (el patrón de
 *   `bitacora_autor_ck`, spec 017). Firmar con un usuario ficticio se descartó en la 017.
 * - `tickets_metodo_ck` admite `'en_linea'`, y `tickets_en_linea_ck` lo amarra al autor: un ticket es `en_linea` si y solo si lo escribió
 *   el sistema. La caja no puede crear un `en_linea` aunque un DTO lo dejara pasar, y la pasarela no puede crear uno en efectivo.
 *   `privadas_metodos_pago_ck` no cambia: la privada nunca configura `en_linea` (`METODOS_CAJA`).
 * - `bitacora_autor_sistema_ck` admite `'pasarela'` (las entradas que escribe la confirmación del pago).
 * No transforma datos: los tickets existentes ya tienen cajero y ningún `en_linea`.
 */
export class TicketAutorSistema1797276800000 implements MigrationInterface {
  name = 'TicketAutorSistema1797276800000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query('ALTER TABLE tickets ADD COLUMN IF NOT EXISTS autor_sistema text NULL');
    await q.query('ALTER TABLE tickets ALTER COLUMN cajero_id DROP NOT NULL');
    for (const nombre of ['tickets_autor_sistema_ck', 'tickets_autor_ck', 'tickets_metodo_ck', 'tickets_en_linea_ck']) {
      await q.query(`ALTER TABLE tickets DROP CONSTRAINT IF EXISTS ${nombre}`);
    }
    await q.query("ALTER TABLE tickets ADD CONSTRAINT tickets_autor_sistema_ck CHECK (autor_sistema IS NULL OR autor_sistema IN ('pasarela'))");
    await q.query('ALTER TABLE tickets ADD CONSTRAINT tickets_autor_ck CHECK (num_nonnulls(cajero_id, autor_sistema) = 1)');
    await q.query("ALTER TABLE tickets ADD CONSTRAINT tickets_metodo_ck CHECK (metodo IN ('efectivo', 'tarjeta', 'transferencia', 'en_linea'))");
    await q.query("ALTER TABLE tickets ADD CONSTRAINT tickets_en_linea_ck CHECK ((metodo = 'en_linea') = (autor_sistema IS NOT NULL))");

    await q.query('ALTER TABLE bitacora DROP CONSTRAINT IF EXISTS bitacora_autor_sistema_ck');
    await q.query("ALTER TABLE bitacora ADD CONSTRAINT bitacora_autor_sistema_ck CHECK (autor_sistema IS NULL OR autor_sistema IN ('migracion', 'recordatorios', 'pasarela'))");
  }

  /** Falla con 55000 si ya hay tickets o bitácora de la pasarela: no se inventa un cajero ni otro autor. */
  public async down(q: QueryRunner): Promise<void> {
    // Con FORCE el dueño no ve filas: se quita para comprobar, en el mismo DO (si falla, se revierte con él).
    await q.query(`DO $$ BEGIN
      EXECUTE 'ALTER TABLE tickets NO FORCE ROW LEVEL SECURITY';
      IF EXISTS (SELECT 1 FROM tickets WHERE cajero_id IS NULL OR metodo = 'en_linea') THEN
        RAISE EXCEPTION 'Hay tickets cobrados en línea: no se revierte el autor de sistema de los tickets' USING ERRCODE = '55000';
      END IF;
      EXECUTE 'ALTER TABLE tickets FORCE ROW LEVEL SECURITY';
      EXECUTE 'ALTER TABLE bitacora NO FORCE ROW LEVEL SECURITY';
      IF EXISTS (SELECT 1 FROM bitacora WHERE autor_sistema = 'pasarela') THEN
        RAISE EXCEPTION 'Hay bitácora escrita por la pasarela: no se revierte el autor de sistema de los tickets' USING ERRCODE = '55000';
      END IF;
      EXECUTE 'ALTER TABLE bitacora FORCE ROW LEVEL SECURITY';
    END $$`);
    await q.query('ALTER TABLE bitacora DROP CONSTRAINT IF EXISTS bitacora_autor_sistema_ck');
    await q.query("ALTER TABLE bitacora ADD CONSTRAINT bitacora_autor_sistema_ck CHECK (autor_sistema IS NULL OR autor_sistema IN ('migracion', 'recordatorios'))");
    for (const nombre of ['tickets_en_linea_ck', 'tickets_metodo_ck', 'tickets_autor_ck', 'tickets_autor_sistema_ck']) {
      await q.query(`ALTER TABLE tickets DROP CONSTRAINT IF EXISTS ${nombre}`);
    }
    await q.query("ALTER TABLE tickets ADD CONSTRAINT tickets_metodo_ck CHECK (metodo IN ('efectivo', 'tarjeta', 'transferencia'))");
    await q.query('ALTER TABLE tickets ALTER COLUMN cajero_id SET NOT NULL');
    await q.query('ALTER TABLE tickets DROP COLUMN IF EXISTS autor_sistema');
  }
}
