import { MigrationInterface, QueryRunner } from 'typeorm';
import { comoAcceso, definer } from '../sql-residente';

/**
 * Spec 020 F2, T-3: el webhook de Openpay y el barrido no traen privada, y `keyloop_app` solo ve `pagos_en_linea` con el contexto de una
 * empresa y su privada puesto. Dos funciones SECURITY DEFINER de `keyloop_acceso` (patrón `recordatorios_privadas`) devuelven solo lo
 * justo para abrir después el contexto de esa privada (rol `pasarela`, RLS normal):
 * - `pago_por_cargo(proveedor, cargo_id, orden_id)`: el pago de un cargo; si ninguno tiene ese cargo, el de esa orden (`order_id` = el id
 *   del pago) solo si todavía no tiene cargo (`creando`, o `expirado` porque el POST nunca respondió). Lo demás del cuerpo del webhook no
 *   se usa: la confirmación siempre consulta a Openpay.
 * - `pagos_por_conciliar(creando_min, ventana_horas)`: lo que revisa el barrido: `creando` de más de `creando_min` minutos, `pendiente` y
 *   `expirado` dentro de la ventana, y todo `por_reembolsar`.
 * Además, el índice `(privada_id, creado_en)` para el tope diario de la privada (S18, `PagosDb.montoDelDia`, con los límites del día local).
 * `keyloop_acceso` gana SELECT (sin escritura) sobre `pagos_en_linea` con una política solo para él. `EXECUTE` solo para `keyloop_app`.
 */
const POR_CARGO = 'pago_por_cargo(text, text, uuid)';
const POR_CONCILIAR = 'pagos_por_conciliar(integer, integer)';

export class PagosEnLineaConciliar1797277100000 implements MigrationInterface {
  name = 'PagosEnLineaConciliar1797277100000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query('CREATE INDEX IF NOT EXISTS pagos_en_linea_privada_creado ON pagos_en_linea (privada_id, creado_en)');
    await q.query('GRANT SELECT ON pagos_en_linea TO keyloop_acceso');
    await q.query('DROP POLICY IF EXISTS acceso ON pagos_en_linea');
    await q.query('CREATE POLICY acceso ON pagos_en_linea FOR SELECT TO keyloop_acceso USING (true)');
    await comoAcceso(q, async () => {
      await q.query(`DROP FUNCTION IF EXISTS ${POR_CARGO}`);
      await q.query(`CREATE FUNCTION pago_por_cargo(p_proveedor text, p_cargo_id text, p_orden_id uuid)
        RETURNS TABLE (pago_id uuid, empresa_id uuid, privada_id uuid) STABLE ${definer} AS $$
        BEGIN
          RETURN QUERY SELECT p.id, p.empresa_id, p.privada_id FROM pagos_en_linea p WHERE p.proveedor = p_proveedor AND p.cargo_id = p_cargo_id;
          IF NOT FOUND AND p_orden_id IS NOT NULL THEN
            RETURN QUERY SELECT p.id, p.empresa_id, p.privada_id FROM pagos_en_linea p
              WHERE p.id = p_orden_id AND p.proveedor = p_proveedor AND p.cargo_id IS NULL AND p.estado IN ('creando', 'expirado');
          END IF;
        END $$`);
      await q.query(`DROP FUNCTION IF EXISTS ${POR_CONCILIAR}`);
      await q.query(`CREATE FUNCTION pagos_por_conciliar(p_creando_min integer, p_ventana_horas integer)
        RETURNS TABLE (pago_id uuid, empresa_id uuid, privada_id uuid, estado text, reembolso_intentos integer, actualizado_en timestamptz) STABLE ${definer} AS $$
        BEGIN
          RETURN QUERY SELECT p.id, p.empresa_id, p.privada_id, p.estado, p.reembolso_intentos, p.actualizado_en FROM pagos_en_linea p
            WHERE p.estado = 'por_reembolsar'
               OR (p.estado IN ('creando', 'pendiente', 'expirado') AND p.creado_en > now() - make_interval(hours => p_ventana_horas)
                   AND (p.estado <> 'creando' OR p.creado_en < now() - make_interval(mins => p_creando_min)))
            ORDER BY p.creado_en, p.id;
        END $$`);
    });
    for (const f of [POR_CARGO, POR_CONCILIAR]) {
      await q.query(`REVOKE ALL ON FUNCTION ${f} FROM PUBLIC`);
      await q.query(`GRANT EXECUTE ON FUNCTION ${f} TO keyloop_app`);
    }
  }

  public async down(q: QueryRunner): Promise<void> {
    await comoAcceso(q, async () => {
      await q.query(`DROP FUNCTION IF EXISTS ${POR_CARGO}`);
      await q.query(`DROP FUNCTION IF EXISTS ${POR_CONCILIAR}`);
    });
    await q.query('DROP POLICY IF EXISTS acceso ON pagos_en_linea');
    await q.query('REVOKE SELECT ON pagos_en_linea FROM keyloop_acceso');
    await q.query('DROP INDEX IF EXISTS pagos_en_linea_privada_creado');
  }
}
