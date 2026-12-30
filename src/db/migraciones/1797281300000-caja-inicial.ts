import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Dinero con el que empieza la caja (SCRUM-82). No crea filas ni toca los cortes que ya existen.
 * - `cajas_iniciales`: una fila por privada con lo que un administrador contó por piezas. `saldo_inicial_centavos` es lo contado menos lo que ya se había
 *   movido en efectivo desde el inicio de `fecha`; puede ser negativo.
 * - Trigger `cajas_iniciales_abierta` (42501): no se da de alta ni se cambia si la privada ya tiene un corte, y `fecha` no cambia. `version` sube con cada UPDATE.
 * - Solo el administrador la escribe. Sin DELETE; el dueño sí puede borrarla (`scripts/limpieza-privada.sql`).
 * `down` falla con 55000 si hay filas: se perdería dinero registrado.
 */
const T = 'cajas_iniciales';
const POLITICAS = ['aislamiento', 'solo_administrador_alta', 'solo_administrador_cambio', 'residente_select', 'residente_insert', 'residente_update', 'residente_delete'];

export class CajaInicial1797281300000 implements MigrationInterface {
  name = 'CajaInicial1797281300000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE TABLE IF NOT EXISTS ${T} (
      creado_en timestamptz NOT NULL DEFAULT clock_timestamp(), creado_por uuid NOT NULL, actualizado_en timestamptz NOT NULL DEFAULT clock_timestamp(), actualizado_por uuid,
      id uuid NOT NULL DEFAULT gen_random_uuid(), empresa_id uuid NOT NULL, privada_id uuid NOT NULL,
      fecha date NOT NULL, monto_centavos bigint NOT NULL, desglose jsonb NOT NULL, saldo_inicial_centavos bigint NOT NULL, version int NOT NULL DEFAULT 1,
      CONSTRAINT ${T}_pk PRIMARY KEY (id),
      CONSTRAINT ${T}_privada_uq UNIQUE (privada_id),
      CONSTRAINT ${T}_privada_fk FOREIGN KEY (empresa_id, privada_id) REFERENCES privadas (empresa_id, id),
      CONSTRAINT ${T}_creado_por_fk FOREIGN KEY (empresa_id, creado_por) REFERENCES usuarios (empresa_id, id),
      CONSTRAINT ${T}_actualizado_por_fk FOREIGN KEY (empresa_id, actualizado_por) REFERENCES usuarios (empresa_id, id),
      CONSTRAINT ${T}_monto_ck CHECK (monto_centavos >= 0 AND coalesce(suma_desglose(desglose, false) = monto_centavos, false)))`);
    await q.query(`GRANT SELECT, INSERT, UPDATE ON ${T} TO keyloop_app`);
    await q.query(`ALTER TABLE ${T} ENABLE ROW LEVEL SECURITY`);
    await q.query(`ALTER TABLE ${T} FORCE ROW LEVEL SECURITY`);
    for (const p of POLITICAS) await q.query(`DROP POLICY IF EXISTS ${p} ON ${T}`);
    const operativa = 'empresa_id = app_empresa() AND privada_id = ANY(app_privadas())';
    await q.query(`CREATE POLICY aislamiento ON ${T} TO keyloop_app USING (${operativa}) WITH CHECK (${operativa})`);
    await q.query(`CREATE POLICY solo_administrador_alta ON ${T} AS RESTRICTIVE FOR INSERT TO keyloop_app WITH CHECK (app_es_administrador())`);
    // USING (true): a quien no es administrador el UPDATE le falla (42501) en vez de no encontrar la fila.
    await q.query(`CREATE POLICY solo_administrador_cambio ON ${T} AS RESTRICTIVE FOR UPDATE TO keyloop_app USING (true) WITH CHECK (app_es_administrador())`);
    const nada = 'NOT app_es_residente()';
    await q.query(`CREATE POLICY residente_select ON ${T} AS RESTRICTIVE FOR SELECT TO keyloop_app USING (${nada})`);
    await q.query(`CREATE POLICY residente_insert ON ${T} AS RESTRICTIVE FOR INSERT TO keyloop_app WITH CHECK (${nada})`);
    await q.query(`CREATE POLICY residente_update ON ${T} AS RESTRICTIVE FOR UPDATE TO keyloop_app USING (${nada}) WITH CHECK (${nada})`);
    await q.query(`CREATE POLICY residente_delete ON ${T} AS RESTRICTIVE FOR DELETE TO keyloop_app USING (${nada})`);
    await q.query(`CREATE OR REPLACE FUNCTION ${T}_abierta() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
      BEGIN
        IF EXISTS (SELECT 1 FROM cierres_caja WHERE privada_id = NEW.privada_id) THEN
          RAISE EXCEPTION 'La caja ya tiene cortes: el dinero inicial no cambia' USING ERRCODE = '42501';
        END IF;
        IF TG_OP = 'UPDATE' THEN
          IF NEW.fecha <> OLD.fecha OR NEW.privada_id <> OLD.privada_id THEN
            RAISE EXCEPTION 'La fecha en la que empezó la caja no cambia' USING ERRCODE = '42501';
          END IF;
          NEW.version := OLD.version + 1;
        END IF;
        RETURN NEW;
      END $$`);
    await q.query(`DROP TRIGGER IF EXISTS ${T}_abierta ON ${T}`);
    await q.query(`CREATE TRIGGER ${T}_abierta BEFORE INSERT OR UPDATE ON ${T} FOR EACH ROW EXECUTE FUNCTION ${T}_abierta()`);
  }

  public async down(q: QueryRunner): Promise<void> {
    // Con FORCE el dueño no ve filas: se quita para comprobar, en el mismo DO (si falla, se revierte con él).
    await q.query(`DO $$ DECLARE hay boolean; BEGIN
      IF to_regclass('public.${T}') IS NOT NULL THEN
        EXECUTE 'ALTER TABLE ${T} NO FORCE ROW LEVEL SECURITY';
        EXECUTE 'SELECT EXISTS (SELECT 1 FROM ${T})' INTO hay;
        IF hay THEN
          RAISE EXCEPTION 'Hay cajas configuradas: no se revierte la migración' USING ERRCODE = '55000';
        END IF;
      END IF;
    END $$`);
    await q.query(`DROP TABLE IF EXISTS ${T}`);
    await q.query(`DROP FUNCTION IF EXISTS ${T}_abierta()`);
  }
}
