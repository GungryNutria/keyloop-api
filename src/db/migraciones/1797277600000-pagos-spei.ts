import { MigrationInterface, QueryRunner } from 'typeorm';
import { comoAcceso, definer } from '../sql-residente';

/**
 * Spec 025, T-1 (ADR 0008, puntos 1 a 5): el pago en línea por SPEI. Escrita a mano e idempotente.
 * - `pagos_en_linea.medio` (`tarjeta`|`spei`): las filas que ya existen quedan en `tarjeta` (el DEFAULT llena las viejas; el código siempre
 *   lo manda). El medio va en el pago, no en el ticket: el ticket sigue `en_linea` para los dos.
 * - `spei_clabe`, `spei_banco`, `spei_referencia`, `spei_convenio`: la referencia que dio Openpay al crear el cargo (`bank_account`). Se
 *   guardan con el `cargo_id` y desde ahí no cambian (riesgo del T-0: que alguien sustituya la CLABE). Solo con `medio = 'spei'`.
 * - `cargo_servicio_centavos` en `pagos_en_linea` y en `tickets` (el cargo por servicio en línea, $6.00 con IVA incluido): fuera del total
 *   del ticket, así que no entra al corte, al 012, a la proyección ni a los reembolsos. En `tickets` un CHECK lo prohíbe fuera de `en_linea`.
 * - `pagos_en_linea.desglose jsonb` (nulo): lo congela la T-2 (anualidad y división).
 * - El trigger `pagos_en_linea_congelado` congela también `medio`, `cargo_servicio_centavos` y `desglose`, y las `spei_*` una vez fijadas.
 * - GRANT por columnas (N6 de `1797277300000-pagos-alertas`): `keyloop_app` actualiza las `spei_*` (las fija `PagosDb.pasar` con
 *   `cargo_creado`); `keyloop_acceso` lee `medio` para el barrido.
 * - `pagos_por_conciliar(creando_min, ventana_tarjeta, ventana_spei)`: la ventana del barrido va por medio (48 h la tarjeta, 96 h SPEI). La
 *   de dos argumentos queda como envoltura (con 96 h para SPEI) para que una api anterior no rompa su barrido durante un rollout mixto (N3,
 *   review #100); se quita cuando ya no haya api anterior.
 * - `pagos_en_linea_cargo_servicio_ck`: el cargo nunca es negativo y solo existe con SPEI (N2, review #100).
 * `down` se niega (55000) si ya hay pagos SPEI o tickets con cargo: son comprobantes de dinero cobrado o por cobrar.
 */
const POR_CONCILIAR_2 = 'pagos_por_conciliar(integer, integer)';
const POR_CONCILIAR_3 = 'pagos_por_conciliar(integer, integer, integer)';
const SPEI = ['spei_clabe', 'spei_banco', 'spei_referencia', 'spei_convenio'];

/** El cuerpo de `pagos_en_linea_congelado`; `spei` agrega las columnas de la 025. */
function congelado(spei: boolean): string {
  const nuevas = spei
    ? `
          OR NEW.medio IS DISTINCT FROM OLD.medio OR NEW.cargo_servicio_centavos IS DISTINCT FROM OLD.cargo_servicio_centavos
          OR NEW.desglose IS DISTINCT FROM OLD.desglose
          ${SPEI.map((c) => `OR (OLD.${c} IS NOT NULL AND NEW.${c} IS DISTINCT FROM OLD.${c})`).join('\n          ')}`
    : '';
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
          OR (OLD.cargo_id IS NOT NULL AND NEW.cargo_id IS DISTINCT FROM OLD.cargo_id)${nuevas} THEN
          RAISE EXCEPTION 'Lo congelado de un pago en línea no cambia' USING ERRCODE = '42501';
        END IF;
        RETURN NEW;
      END $$`;
}

export class PagosSpei1797277600000 implements MigrationInterface {
  name = 'PagosSpei1797277600000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE pagos_en_linea
      ADD COLUMN IF NOT EXISTS medio text NOT NULL DEFAULT 'tarjeta',
      ADD COLUMN IF NOT EXISTS spei_clabe text, ADD COLUMN IF NOT EXISTS spei_banco text,
      ADD COLUMN IF NOT EXISTS spei_referencia text, ADD COLUMN IF NOT EXISTS spei_convenio text,
      ADD COLUMN IF NOT EXISTS cargo_servicio_centavos bigint NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS desglose jsonb`);
    for (const c of ['medio', 'spei', 'cargo_servicio']) await q.query(`ALTER TABLE pagos_en_linea DROP CONSTRAINT IF EXISTS pagos_en_linea_${c}_ck`);
    await q.query("ALTER TABLE pagos_en_linea ADD CONSTRAINT pagos_en_linea_medio_ck CHECK (medio IN ('tarjeta', 'spei'))");
    await q.query(`ALTER TABLE pagos_en_linea ADD CONSTRAINT pagos_en_linea_spei_ck CHECK (medio = 'spei' OR num_nonnulls(${SPEI.join(', ')}) = 0)`);
    await q.query("ALTER TABLE pagos_en_linea ADD CONSTRAINT pagos_en_linea_cargo_servicio_ck CHECK (cargo_servicio_centavos >= 0 AND (medio = 'spei' OR cargo_servicio_centavos = 0))");

    await q.query('ALTER TABLE tickets ADD COLUMN IF NOT EXISTS cargo_servicio_centavos bigint NOT NULL DEFAULT 0');
    await q.query('ALTER TABLE tickets DROP CONSTRAINT IF EXISTS tickets_cargo_servicio_ck');
    await q.query("ALTER TABLE tickets ADD CONSTRAINT tickets_cargo_servicio_ck CHECK (cargo_servicio_centavos >= 0 AND (cargo_servicio_centavos = 0 OR metodo = 'en_linea'))");

    await q.query(congelado(true));

    await q.query(`GRANT UPDATE (${SPEI.join(', ')}) ON pagos_en_linea TO keyloop_app`);
    await q.query('GRANT SELECT (medio) ON pagos_en_linea TO keyloop_acceso');

    await comoAcceso(q, async () => {
      await q.query(`DROP FUNCTION IF EXISTS ${POR_CONCILIAR_3}`);
      await q.query(`CREATE FUNCTION pagos_por_conciliar(p_creando_min integer, p_ventana_tarjeta integer, p_ventana_spei integer)
        RETURNS TABLE (pago_id uuid, empresa_id uuid, privada_id uuid, estado text, reembolso_intentos integer, actualizado_en timestamptz) STABLE ${definer} AS $$
        BEGIN
          RETURN QUERY SELECT p.id, p.empresa_id, p.privada_id, p.estado, p.reembolso_intentos, p.actualizado_en FROM pagos_en_linea p
            WHERE p.estado = 'por_reembolsar'
               OR (p.estado IN ('creando', 'pendiente', 'expirado')
                   AND p.creado_en > now() - make_interval(hours => CASE p.medio WHEN 'spei' THEN p_ventana_spei ELSE p_ventana_tarjeta END)
                   AND (p.estado <> 'creando' OR p.creado_en < now() - make_interval(mins => p_creando_min)))
            ORDER BY p.creado_en, p.id;
        END $$`);
      // N3: la envoltura para la api anterior (su ventana para la tarjeta; SPEI con la suya de 96 h).
      await q.query(`CREATE OR REPLACE FUNCTION pagos_por_conciliar(p_creando_min integer, p_ventana_horas integer)
        RETURNS TABLE (pago_id uuid, empresa_id uuid, privada_id uuid, estado text, reembolso_intentos integer, actualizado_en timestamptz) STABLE ${definer} AS $$
        BEGIN
          RETURN QUERY SELECT * FROM pagos_por_conciliar(p_creando_min, p_ventana_horas, 96);
        END $$`);
    });
    for (const f of [POR_CONCILIAR_3, POR_CONCILIAR_2]) {
      await q.query(`REVOKE ALL ON FUNCTION ${f} FROM PUBLIC`);
      await q.query(`GRANT EXECUTE ON FUNCTION ${f} TO keyloop_app`);
    }
  }

  /** Falla con 55000 si ya hay pagos SPEI o tickets con cargo por servicio. */
  public async down(q: QueryRunner): Promise<void> {
    // Con FORCE el dueño no ve filas: se quita para comprobar y se restituye en el mismo DO (si falla, se revierte con él).
    await q.query(`DO $$ BEGIN
      EXECUTE 'ALTER TABLE pagos_en_linea NO FORCE ROW LEVEL SECURITY';
      EXECUTE 'ALTER TABLE tickets NO FORCE ROW LEVEL SECURITY';
      IF EXISTS (SELECT 1 FROM pagos_en_linea WHERE medio <> 'tarjeta' OR cargo_servicio_centavos <> 0 OR desglose IS NOT NULL)
         OR EXISTS (SELECT 1 FROM tickets WHERE cargo_servicio_centavos <> 0) THEN
        RAISE EXCEPTION 'Hay pagos SPEI o tickets con cargo por servicio: no se revierte la migración de SPEI' USING ERRCODE = '55000';
      END IF;
      EXECUTE 'ALTER TABLE pagos_en_linea FORCE ROW LEVEL SECURITY';
      EXECUTE 'ALTER TABLE tickets FORCE ROW LEVEL SECURITY';
    END $$`);

    await comoAcceso(q, async () => {
      await q.query(`DROP FUNCTION IF EXISTS ${POR_CONCILIAR_3}`);
      await q.query(`DROP FUNCTION IF EXISTS ${POR_CONCILIAR_2}`);
      // La versión de `1797277100000-pagos-en-linea-conciliar`, tal cual.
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
    await q.query(`REVOKE ALL ON FUNCTION ${POR_CONCILIAR_2} FROM PUBLIC`);
    await q.query(`GRANT EXECUTE ON FUNCTION ${POR_CONCILIAR_2} TO keyloop_app`);

    // El trigger primero: su versión anterior ya no menciona las columnas que se van.
    await q.query(congelado(false));
    await q.query('ALTER TABLE tickets DROP CONSTRAINT IF EXISTS tickets_cargo_servicio_ck');
    await q.query('ALTER TABLE tickets DROP COLUMN IF EXISTS cargo_servicio_centavos');
    // Los CHECKs y los GRANT por columna se van con las columnas.
    await q.query(`ALTER TABLE pagos_en_linea DROP COLUMN IF EXISTS medio, ${SPEI.map((c) => `DROP COLUMN IF EXISTS ${c}`).join(', ')},
      DROP COLUMN IF EXISTS cargo_servicio_centavos, DROP COLUMN IF EXISTS desglose`);
  }
}
