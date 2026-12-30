import { MigrationInterface, QueryRunner } from 'typeorm';

/** Lo que imprime un ticket de la persona: solo un cambio en alguno de estos crea versión. */
const CAMPOS = ['tipo', 'nombre', 'celular', 'razon_social', 'escuela', 'alumno', 'unidad_id'];
const de = (alias: string) => CAMPOS.map((c) => `${alias}.${c}`).join(', ');
const OPERATIVA = 'empresa_id = app_empresa() AND privada_id = ANY(app_privadas())';
const NADA = 'NOT app_es_residente()';
const SOLO_LO_SUYO = 'NOT app_es_residente() OR titular_id = app_titular()';
const V = 'titulares_versiones';

/**
 * SCRUM-85, etapa 5: el ticket se reimprime con los datos que tenía la persona al cobrar.
 * - `titulares_versiones`: solo se inserta (un trigger da 42501 al cambiarla). La vigente es la de `numero` mayor.
 * - La llena un trigger AFTER en `titulares`, al dar de alta o si cambia uno de los campos que imprime el ticket: cubre la caja, la conversión, el portal y la
 *   importación. Es AFTER porque en un `ON CONFLICT DO UPDATE` un BEFORE INSERT también corre para filas que ya existían.
 * - `tickets.titular_version_id`: la pone un trigger BEFORE INSERT. Puede quedar nula: sin versión se cobra igual y el PDF usa los datos de hoy.
 * - Los triggers corren con el rol de quien escribe (sin SECURITY DEFINER): con FORCE, el dueño de las tablas no ve filas.
 * - Lo de antes: una versión por titular con sus datos de hoy, y sus tickets apuntan a ella: imprimen lo mismo. No se inventa historia ni se borra nada.
 * La API anterior sigue funcionando sobre esta base. `down` falla con 55000 si algún titular ya tiene más de una versión.
 */
export class TitularesVersiones1797281800000 implements MigrationInterface {
  name = 'TitularesVersiones1797281800000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE TABLE IF NOT EXISTS ${V} (
      id uuid NOT NULL DEFAULT gen_random_uuid(), empresa_id uuid NOT NULL, privada_id uuid NOT NULL, titular_id uuid NOT NULL, numero integer NOT NULL,
      tipo text NOT NULL, nombre text NOT NULL, celular text, razon_social text, escuela text, alumno text, unidad_id uuid,
      creado_en timestamptz NOT NULL DEFAULT now(), creado_por uuid,
      CONSTRAINT ${V}_pk PRIMARY KEY (id),
      CONSTRAINT ${V}_numero_uq UNIQUE (titular_id, numero),
      CONSTRAINT ${V}_titular_uq UNIQUE (privada_id, titular_id, id),
      CONSTRAINT ${V}_privada_fk FOREIGN KEY (empresa_id, privada_id) REFERENCES privadas (empresa_id, id),
      CONSTRAINT ${V}_titular_id_fk FOREIGN KEY (privada_id, titular_id) REFERENCES titulares (privada_id, id),
      CONSTRAINT ${V}_unidad_id_fk FOREIGN KEY (privada_id, unidad_id) REFERENCES unidades (privada_id, id))`);
    await q.query(`GRANT SELECT, INSERT ON ${V} TO keyloop_app`);
    await q.query(`ALTER TABLE ${V} ENABLE ROW LEVEL SECURITY`);
    await q.query(`DROP POLICY IF EXISTS aislamiento ON ${V}`);
    await q.query(`CREATE POLICY aislamiento ON ${V} TO keyloop_app USING (${OPERATIVA}) WITH CHECK (${OPERATIVA})`);
    for (const p of ['select', 'insert', 'update', 'delete']) await q.query(`DROP POLICY IF EXISTS residente_${p} ON ${V}`);
    // El residente edita su titular desde el portal: el trigger lee y escribe con su rol.
    await q.query(`CREATE POLICY residente_select ON ${V} AS RESTRICTIVE FOR SELECT TO keyloop_app USING (${SOLO_LO_SUYO})`);
    await q.query(`CREATE POLICY residente_insert ON ${V} AS RESTRICTIVE FOR INSERT TO keyloop_app WITH CHECK (${SOLO_LO_SUYO})`);
    await q.query(`CREATE POLICY residente_update ON ${V} AS RESTRICTIVE FOR UPDATE TO keyloop_app USING (${NADA}) WITH CHECK (${NADA})`);
    await q.query(`CREATE POLICY residente_delete ON ${V} AS RESTRICTIVE FOR DELETE TO keyloop_app USING (${NADA})`);
    await q.query('ALTER TABLE tickets ADD COLUMN IF NOT EXISTS titular_version_id uuid NULL');

    // Con FORCE el dueño no ve filas.
    for (const t of ['titulares', 'tickets', V]) await q.query(`ALTER TABLE ${t} NO FORCE ROW LEVEL SECURITY`);
    await q.query(`INSERT INTO ${V} (empresa_id, privada_id, titular_id, numero, ${CAMPOS.join(', ')})
      SELECT t.empresa_id, t.privada_id, t.id, 1, ${de('t')} FROM titulares t WHERE NOT EXISTS (SELECT 1 FROM ${V} v WHERE v.titular_id = t.id)`);
    // La vigente de todos en una sola lectura: buscarla ticket por ticket tardaba 44 s con 100 mil, con la caja detenida.
    await q.query(`UPDATE tickets t SET titular_version_id = v.id FROM (SELECT DISTINCT ON (titular_id) titular_id, id FROM ${V} ORDER BY titular_id, numero DESC) v
      WHERE v.titular_id = t.titular_id AND t.titular_version_id IS NULL`);
    for (const t of ['titulares', 'tickets', V]) await q.query(`ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`);
    await q.query('ALTER TABLE tickets DROP CONSTRAINT IF EXISTS tickets_titular_version_fk');
    await q.query(`ALTER TABLE tickets ADD CONSTRAINT tickets_titular_version_fk FOREIGN KEY (privada_id, titular_id, titular_version_id) REFERENCES ${V} (privada_id, titular_id, id)`);

    // Con la fila del titular ya bloqueada por quien la escribe, dos cambios a la vez no toman el mismo número.
    await q.query(`CREATE OR REPLACE FUNCTION titulares_version() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
      BEGIN
        INSERT INTO ${V} (empresa_id, privada_id, titular_id, numero, ${CAMPOS.join(', ')}, creado_por)
          VALUES (NEW.empresa_id, NEW.privada_id, NEW.id, coalesce((SELECT max(numero) FROM ${V} WHERE titular_id = NEW.id), 0) + 1, ${de('NEW')},
            CASE TG_OP WHEN 'INSERT' THEN NEW.creado_por ELSE NEW.actualizado_por END);
        RETURN NULL;
      END $$`);
    for (const t of ['titulares_version_alta', 'titulares_version_cambio']) await q.query(`DROP TRIGGER IF EXISTS ${t} ON titulares`);
    await q.query('CREATE TRIGGER titulares_version_alta AFTER INSERT ON titulares FOR EACH ROW EXECUTE FUNCTION titulares_version()');
    await q.query(`CREATE TRIGGER titulares_version_cambio AFTER UPDATE ON titulares FOR EACH ROW WHEN ((${de('OLD')}) IS DISTINCT FROM (${de('NEW')})) EXECUTE FUNCTION titulares_version()`);

    await q.query(`CREATE OR REPLACE FUNCTION tickets_titular_version() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
      BEGIN
        NEW.titular_version_id := (SELECT id FROM ${V} WHERE titular_id = NEW.titular_id ORDER BY numero DESC LIMIT 1);
        RETURN NEW;
      END $$`);
    await q.query('DROP TRIGGER IF EXISTS tickets_titular_version ON tickets');
    await q.query('CREATE TRIGGER tickets_titular_version BEFORE INSERT ON tickets FOR EACH ROW WHEN (NEW.titular_version_id IS NULL) EXECUTE FUNCTION tickets_titular_version()');

    await q.query(`CREATE OR REPLACE FUNCTION ${V}_fija() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
      BEGIN
        RAISE EXCEPTION 'Una versión de los datos de un titular no cambia' USING ERRCODE = '42501';
      END $$`);
    await q.query(`DROP TRIGGER IF EXISTS ${V}_fija ON ${V}`);
    await q.query(`CREATE TRIGGER ${V}_fija BEFORE UPDATE ON ${V} FOR EACH ROW EXECUTE FUNCTION ${V}_fija()`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE ${V} NO FORCE ROW LEVEL SECURITY`);
    await q.query(`DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM ${V} GROUP BY titular_id HAVING count(*) > 1) THEN
        RAISE EXCEPTION 'Hay titulares con más de una versión: no se revierte la migración' USING ERRCODE = '55000';
      END IF;
    END $$`);
    await q.query('DROP TRIGGER IF EXISTS tickets_titular_version ON tickets');
    for (const t of ['titulares_version_alta', 'titulares_version_cambio']) await q.query(`DROP TRIGGER IF EXISTS ${t} ON titulares`);
    await q.query('ALTER TABLE tickets DROP COLUMN IF EXISTS titular_version_id');
    await q.query(`DROP TABLE IF EXISTS ${V}`);
    for (const f of ['tickets_titular_version', 'titulares_version', `${V}_fija`]) await q.query(`DROP FUNCTION IF EXISTS ${f}()`);
  }
}
