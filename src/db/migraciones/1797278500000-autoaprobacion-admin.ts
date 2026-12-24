import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Aprobación automática del administrador (spec 035, T-1). Escrita a mano e idempotente; `down` se niega (55000) si ya hay algo
 * autoaprobado, como `1797276000000-solicitud-suspension`: no deja a medias lo que el CHECK de antes no habría dejado nacer.
 *
 * La regla de dos personas deja de ser un CHECK (que no distingue rol) y pasa a dos políticas RESTRICTIVE de `solicitudes`, que la
 * exigen salvo para el rol `administrador` (`app.rol`, el de la sesión de ese momento):
 * - Se quitan `solicitudes_dos_personas_ck` (nadie resuelve lo que pidió ni lo que cobró), `reembolsos_dos_personas_ck` y
 *   `pagos_en_linea_devoluciones_dos_personas_ck` (quien autoriza no es quien solicitó).
 * - `dos_personas_insert` y `dos_personas_update` (`TO keyloop_app`): una fila resuelta por quien la pidió o por quien cobró solo pasa
 *   con `app_es_administrador()`. Un supervisor o un cajero siguen frenados por la base (42501), no solo por la API.
 * - `reembolsos` tiene su propia política RESTRICTIVE `dos_personas_insert` (`autorizo_por <> solicitado_por` salvo el administrador):
 *   la FK `solicitud_id` solo exige que la solicitud exista, no que la haya aprobado otra persona, así que no protege la regla.
 * - `pagos_en_linea_devoluciones` queda cubierta de forma indirecta: exige `solicitud_id` (FK) y se escribe en la misma transacción que
 *   la solicitud; no se mira el rol en ella porque las devoluciones se insertan con el rol `pasarela`.
 */
const DEVOLUCIONES = 'pagos_en_linea_devoluciones';
const DOS_PERSONAS_REEMBOLSO = 'app_es_administrador() OR autorizo_por <> solicitado_por';
const DOS_PERSONAS = 'resuelta_por IS NULL OR app_es_administrador() OR (resuelta_por <> solicitada_por AND (registro_dinero_por IS NULL OR resuelta_por <> registro_dinero_por))';

export class AutoaprobacionAdmin1797278500000 implements MigrationInterface {
  name = 'AutoaprobacionAdmin1797278500000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query("CREATE OR REPLACE FUNCTION app_es_administrador() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT COALESCE(current_setting('app.rol', true) = 'administrador', false) $$");
    await q.query('GRANT EXECUTE ON FUNCTION app_es_administrador() TO keyloop_app');
    // Las políticas primero: nunca queda una ventana sin ninguna de las dos defensas.
    await q.query('DROP POLICY IF EXISTS dos_personas_insert ON solicitudes');
    await q.query(`CREATE POLICY dos_personas_insert ON solicitudes AS RESTRICTIVE FOR INSERT TO keyloop_app WITH CHECK (${DOS_PERSONAS})`);
    await q.query('DROP POLICY IF EXISTS dos_personas_update ON solicitudes');
    await q.query(`CREATE POLICY dos_personas_update ON solicitudes AS RESTRICTIVE FOR UPDATE TO keyloop_app USING (true) WITH CHECK (${DOS_PERSONAS})`);
    await q.query('DROP POLICY IF EXISTS dos_personas_insert ON reembolsos');
    await q.query(`CREATE POLICY dos_personas_insert ON reembolsos AS RESTRICTIVE FOR INSERT TO keyloop_app WITH CHECK (${DOS_PERSONAS_REEMBOLSO})`);
    await q.query('ALTER TABLE solicitudes DROP CONSTRAINT IF EXISTS solicitudes_dos_personas_ck');
    await q.query('ALTER TABLE reembolsos DROP CONSTRAINT IF EXISTS reembolsos_dos_personas_ck');
    await q.query(`ALTER TABLE ${DEVOLUCIONES} DROP CONSTRAINT IF EXISTS ${DEVOLUCIONES}_dos_personas_ck`);
  }

  public async down(q: QueryRunner): Promise<void> {
    // Con FORCE el dueño tampoco ve filas: se quita para comprobar con los datos reales y se vuelve a poner. Todo en un solo DO, así
    // que si una comprobación falla el NO FORCE se revierte con ella.
    await q.query(`DO $$ BEGIN
      EXECUTE 'ALTER TABLE solicitudes NO FORCE ROW LEVEL SECURITY';
      EXECUTE 'ALTER TABLE reembolsos NO FORCE ROW LEVEL SECURITY';
      EXECUTE 'ALTER TABLE ${DEVOLUCIONES} NO FORCE ROW LEVEL SECURITY';
      IF EXISTS (SELECT 1 FROM solicitudes WHERE resuelta_por IS NOT NULL AND (resuelta_por = solicitada_por OR resuelta_por = registro_dinero_por)) THEN
        RAISE EXCEPTION 'Hay solicitudes autoaprobadas: no se revierte la migración de aprobación automática' USING ERRCODE = '55000';
      END IF;
      IF EXISTS (SELECT 1 FROM reembolsos WHERE autorizo_por = solicitado_por) THEN
        RAISE EXCEPTION 'Hay reembolsos autoaprobados: no se revierte la migración de aprobación automática' USING ERRCODE = '55000';
      END IF;
      IF EXISTS (SELECT 1 FROM ${DEVOLUCIONES} WHERE autorizo_por = solicitado_por) THEN
        RAISE EXCEPTION 'Hay devoluciones autoaprobadas: no se revierte la migración de aprobación automática' USING ERRCODE = '55000';
      END IF;
      EXECUTE 'ALTER TABLE solicitudes FORCE ROW LEVEL SECURITY';
      EXECUTE 'ALTER TABLE reembolsos FORCE ROW LEVEL SECURITY';
      EXECUTE 'ALTER TABLE ${DEVOLUCIONES} FORCE ROW LEVEL SECURITY';
    END $$`);
    await q.query('ALTER TABLE solicitudes DROP CONSTRAINT IF EXISTS solicitudes_dos_personas_ck');
    await q.query('ALTER TABLE solicitudes ADD CONSTRAINT solicitudes_dos_personas_ck CHECK (resuelta_por IS NULL OR (resuelta_por <> solicitada_por AND (registro_dinero_por IS NULL OR resuelta_por <> registro_dinero_por)))');
    await q.query('ALTER TABLE reembolsos DROP CONSTRAINT IF EXISTS reembolsos_dos_personas_ck');
    await q.query('ALTER TABLE reembolsos ADD CONSTRAINT reembolsos_dos_personas_ck CHECK (autorizo_por <> solicitado_por)');
    await q.query(`ALTER TABLE ${DEVOLUCIONES} DROP CONSTRAINT IF EXISTS ${DEVOLUCIONES}_dos_personas_ck`);
    await q.query(`ALTER TABLE ${DEVOLUCIONES} ADD CONSTRAINT ${DEVOLUCIONES}_dos_personas_ck CHECK (autorizo_por <> solicitado_por)`);
    await q.query('DROP POLICY IF EXISTS dos_personas_insert ON reembolsos');
    await q.query('DROP POLICY IF EXISTS dos_personas_update ON solicitudes');
    await q.query('DROP POLICY IF EXISTS dos_personas_insert ON solicitudes');
    await q.query('DROP FUNCTION IF EXISTS app_es_administrador()');
  }
}
