import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Campos opcionales (2026-11-27, REQ-52, REQ-125 a REQ-128): las placas del vehículo y la tenencia del residente dejan de ser
 * obligatorias. Un vehículo se identifica con placas o con marca; el residente solo exige su unidad.
 *
 * Los UPDATE de limpieza se hacen con RLS sin FORCE, porque el dueño no tiene política y con FORCE no vería ninguna fila.
 */
export class CamposOpcionales1795733600000 implements MigrationInterface {
  name = 'CamposOpcionales1795733600000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query('ALTER TABLE vehiculos ALTER COLUMN placas DROP NOT NULL, ALTER COLUMN placas_norm DROP NOT NULL');
    // Limpia lo que haya dejado el ensayo con el texto de relleno de PR #7 (en producción no hay vehículos).
    await q.query('ALTER TABLE tags NO FORCE ROW LEVEL SECURITY');
    await q.query('ALTER TABLE vehiculos NO FORCE ROW LEVEL SECURITY');
    await q.query("UPDATE vehiculos SET placas = NULL, placas_norm = NULL WHERE placas_norm = 'sinplacas'");
    await q.query("UPDATE vehiculos SET marca_modelo = NULL WHERE marca_modelo IN ('', 'SIN IDENTIFICAR')");
    // Un vehículo que queda sin marca ni placas no se puede identificar (P-OPC-5): se quita y sus TAGs quedan sin vehículo.
    await q.query('UPDATE tags SET vehiculo_id = NULL WHERE vehiculo_id IN (SELECT id FROM vehiculos WHERE placas IS NULL AND marca_modelo IS NULL)');
    await q.query('DELETE FROM vehiculos WHERE placas IS NULL AND marca_modelo IS NULL');
    await q.query('ALTER TABLE vehiculos FORCE ROW LEVEL SECURITY');
    await q.query('ALTER TABLE tags FORCE ROW LEVEL SECURITY');
    await q.query('ALTER TABLE vehiculos ADD CONSTRAINT vehiculos_identificable_ck CHECK (placas IS NOT NULL OR marca_modelo IS NOT NULL)');
    await q.query('ALTER TABLE vehiculos ADD CONSTRAINT vehiculos_placas_norm_ck CHECK ((placas IS NULL) = (placas_norm IS NULL))');
    await q.query('ALTER TABLE titulares DROP CONSTRAINT titulares_residente_ck');
    await q.query("ALTER TABLE titulares ADD CONSTRAINT titulares_residente_ck CHECK (tipo <> 'residente' OR unidad_id IS NOT NULL)");
  }

  /** Solo desarrollo: los vehículos sin placas se borran (y sus TAGs quedan sin vehículo) para poder volver a `NOT NULL`. */
  public async down(q: QueryRunner): Promise<void> {
    await q.query('ALTER TABLE titulares DROP CONSTRAINT titulares_residente_ck');
    // NOT VALID: exige tenencia a los residentes nuevos sin reprobar a los que ya se capturaron sin ella.
    await q.query("ALTER TABLE titulares ADD CONSTRAINT titulares_residente_ck CHECK (tipo <> 'residente' OR (unidad_id IS NOT NULL AND tenencia IS NOT NULL)) NOT VALID");
    await q.query('ALTER TABLE vehiculos DROP CONSTRAINT vehiculos_placas_norm_ck');
    await q.query('ALTER TABLE vehiculos DROP CONSTRAINT vehiculos_identificable_ck');
    await q.query('ALTER TABLE tags NO FORCE ROW LEVEL SECURITY');
    await q.query('ALTER TABLE vehiculos NO FORCE ROW LEVEL SECURITY');
    await q.query('UPDATE tags SET vehiculo_id = NULL WHERE vehiculo_id IN (SELECT id FROM vehiculos WHERE placas IS NULL)');
    await q.query(`DELETE FROM vehiculos v WHERE v.placas IS NULL
      AND NOT EXISTS (SELECT 1 FROM marbetes m WHERE m.vehiculo_id = v.id)
      AND NOT EXISTS (SELECT 1 FROM marbete_asignaciones a WHERE a.vehiculo_id = v.id)`);
    await q.query('ALTER TABLE vehiculos FORCE ROW LEVEL SECURITY');
    await q.query('ALTER TABLE tags FORCE ROW LEVEL SECURITY');
    await q.query('ALTER TABLE vehiculos ALTER COLUMN placas SET NOT NULL, ALTER COLUMN placas_norm SET NOT NULL');
  }
}
