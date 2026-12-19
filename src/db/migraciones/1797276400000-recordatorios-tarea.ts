import { MigrationInterface, QueryRunner } from 'typeorm';
import { comoAcceso, definer } from '../sql-residente';

/**
 * Spec 021 (T-3): la tarea programada de recordatorios recorre todas las privadas, pero `keyloop_app` solo ve privadas con el contexto
 * de una empresa puesto. `recordatorios_privadas()` (SECURITY DEFINER de `keyloop_acceso`, que ya lee `privadas`) devuelve solo lo que
 * el job necesita para decidir si le toca: empresa, privada, zona horaria y hora, de las privadas activas con recordatorios encendidos.
 * Lo demás lo lee el job con el contexto de esa privada (RLS normal, rol `tarea`). `EXECUTE` solo para `keyloop_app`.
 */
const FIRMA = 'recordatorios_privadas()';

export class RecordatoriosTarea1797276400000 implements MigrationInterface {
  name = 'RecordatoriosTarea1797276400000';

  public async up(q: QueryRunner): Promise<void> {
    await comoAcceso(q, async () => {
      await q.query(`DROP FUNCTION IF EXISTS ${FIRMA}`);
      await q.query(`CREATE FUNCTION ${FIRMA}
        RETURNS TABLE (empresa_id uuid, privada_id uuid, zona_horaria text, recordatorios_hora integer) STABLE ${definer} AS $$
        BEGIN
          RETURN QUERY SELECT p.empresa_id, p.id, p.zona_horaria, p.recordatorios_hora FROM privadas p
            WHERE p.estado = 'activa' AND p.recordatorios_activos ORDER BY p.id;
        END $$`);
    });
    await q.query(`REVOKE ALL ON FUNCTION ${FIRMA} FROM PUBLIC`);
    await q.query(`GRANT EXECUTE ON FUNCTION ${FIRMA} TO keyloop_app`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await comoAcceso(q, async () => {
      await q.query(`DROP FUNCTION IF EXISTS ${FIRMA}`);
    });
  }
}
