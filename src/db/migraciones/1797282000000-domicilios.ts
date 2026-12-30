import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Domicilios (spec 058, E1): colonia → calle → edificio → departamento o casa. La colonia y el edificio son opcionales.
 * - `colonias` y `edificios` nuevas; `calles.colonia_id` y `unidades.edificio_id` (vacíos donde no aplica). Ningún id, clave ni texto cambia.
 * - La llave de `unidades` a `edificios` incluye la calle: una casa no puede quedar en un edificio de otra calle. Con ON UPDATE CASCADE, al cambiar un
 *   edificio de calle sus casas lo siguen.
 * - `calles_nombre_uq` admite la misma calle en dos colonias; `unidades_clave_uq` solo cuenta las activas.
 * - Relleno: un edificio por cada (calle, edificio normalizado), con la forma de escribirlo más usada. Si una casa con edificio queda sin ligar, o cambió
 *   algún dato que no debía, falla y se revierte completa.
 * - `unidades.edificio` se conserva y se sigue escribiendo para poder volver a la API anterior, pero nada debe leerla. El trigger `unidades_edificio_liga`
 *   liga lo que escriba esa versión, que no conoce `edificio_id`. Los dos se quitan en la E5.
 * `down` falla con 55000 si perdería algo: colonias, «dentro del fraccionamiento» o claves repetidas entre casas activas y de baja.
 */
const OPERATIVA = 'empresa_id = app_empresa() AND privada_id = ANY(app_privadas())';
const NADA = 'NOT app_es_residente()';
const SU_EDIFICIO = 'id = (SELECT edificio_id FROM unidades WHERE id = (SELECT unidad_id FROM titulares WHERE id = app_titular()))';
/** Lo que ve el residente de cada tabla nueva: de su casa, solo el edificio, como hoy su calle. */
const LEE = { colonias: NADA, edificios: `${NADA} OR ${SU_EDIFICIO}` };
const TABLAS = ['calles', 'unidades'];
/** Todo lo que la migración no debe cambiar de las casas. */
const HUELLA = "SELECT count(*) || ' ' || md5(coalesce(string_agg(concat_ws('|', id, clave, calle_id, coalesce(edificio, '-'), interior, busqueda, estado), ',' ORDER BY id), '')) FROM unidades";

export class Domicilios1797282000000 implements MigrationInterface {
  name = 'Domicilios1797282000000';

  public async up(q: QueryRunner): Promise<void> {
    // Desde el principio y hasta el final: ninguna casa nueva puede quedar entre el relleno y el trigger.
    await q.query('LOCK TABLE calles, unidades IN ACCESS EXCLUSIVE MODE');

    const auditoria = 'creado_en timestamptz NOT NULL DEFAULT now(), creado_por uuid, actualizado_en timestamptz NOT NULL DEFAULT now(), actualizado_por uuid';
    const comunes = (t: string) => `id uuid NOT NULL DEFAULT gen_random_uuid(), empresa_id uuid NOT NULL, privada_id uuid NOT NULL, ${auditoria},
      nombre text NOT NULL, nombre_norm text NOT NULL, estado text NOT NULL DEFAULT 'activa',
      CONSTRAINT ${t}_pk PRIMARY KEY (id), CONSTRAINT ${t}_estado_ck CHECK (estado IN ('activa', 'baja')), CONSTRAINT ${t}_nombre_ck CHECK (nombre_norm <> ''),
      CONSTRAINT ${t}_privada_fk FOREIGN KEY (empresa_id, privada_id) REFERENCES privadas (empresa_id, id)`;
    await q.query(`CREATE TABLE colonias (${comunes('colonias')}, CONSTRAINT colonias_privada_id_uq UNIQUE (privada_id, id))`);
    await q.query("CREATE UNIQUE INDEX colonias_nombre_uq ON colonias (privada_id, nombre_norm) WHERE estado = 'activa'");
    await q.query(`CREATE TABLE edificios (${comunes('edificios')}, calle_id uuid NOT NULL, dentro_fraccionamiento boolean,
      CONSTRAINT edificios_calle_id_uq UNIQUE (privada_id, calle_id, id),
      CONSTRAINT edificios_calle_id_fk FOREIGN KEY (privada_id, calle_id) REFERENCES calles (privada_id, id))`);
    await q.query("CREATE UNIQUE INDEX edificios_nombre_uq ON edificios (privada_id, calle_id, nombre_norm) WHERE estado = 'activa'");
    await q.query('ALTER TABLE calles ADD COLUMN colonia_id uuid NULL');
    await q.query('ALTER TABLE unidades ADD COLUMN edificio_id uuid NULL');
    for (const [t, lee] of Object.entries(LEE)) {
      await q.query(`GRANT SELECT, INSERT, UPDATE ON ${t} TO keyloop_app`);
      await q.query(`CREATE POLICY aislamiento ON ${t} TO keyloop_app USING (${OPERATIVA}) WITH CHECK (${OPERATIVA})`);
      await q.query(`CREATE POLICY residente_select ON ${t} AS RESTRICTIVE FOR SELECT TO keyloop_app USING (${lee})`);
      await q.query(`CREATE POLICY residente_insert ON ${t} AS RESTRICTIVE FOR INSERT TO keyloop_app WITH CHECK (${NADA})`);
      await q.query(`CREATE POLICY residente_update ON ${t} AS RESTRICTIVE FOR UPDATE TO keyloop_app USING (${NADA}) WITH CHECK (${NADA})`);
      await q.query(`CREATE POLICY residente_delete ON ${t} AS RESTRICTIVE FOR DELETE TO keyloop_app USING (${NADA})`);
    }
    await q.query('DROP INDEX calles_nombre_uq');
    // NULLS NOT DISTINCT: sin colonia, dos calles activas iguales siguen chocando.
    await q.query("CREATE UNIQUE INDEX calles_nombre_uq ON calles (privada_id, colonia_id, nombre_norm) NULLS NOT DISTINCT WHERE estado = 'activa'");
    await q.query('DROP INDEX unidades_clave_uq');
    await q.query("CREATE UNIQUE INDEX unidades_clave_uq ON unidades (privada_id, clave) WHERE estado = 'activa'");

    // La misma regla que `normalizarEdificio` (core/unidad.ts); `pg_c_utf8` da minúsculas y espacios Unicode sin depender del idioma de la base.
    await q.query(`CREATE FUNCTION edificio_norm(x text) RETURNS text LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
      SELECT regexp_replace(btrim(regexp_replace(lower(regexp_replace(normalize(x, NFD), '[\\u0300-\\u036f]', '', 'g') COLLATE pg_c_utf8), '\\s+', ' ', 'g')),
        '^(torre|edificio|edif\\.?|bloque)\\s+', '') $$`);

    // Con FORCE el dueño no ve filas.
    for (const t of [...TABLAS, 'edificios']) await q.query(`ALTER TABLE ${t} NO FORCE ROW LEVEL SECURITY`);
    await q.query(`DO $$
      DECLARE antes text; despues text; sueltas bigint;
      BEGIN
        ${HUELLA} INTO antes;
        INSERT INTO edificios (empresa_id, privada_id, calle_id, nombre, nombre_norm)
          SELECT DISTINCT ON (privada_id, calle_id, norm) empresa_id, privada_id, calle_id, nombre, norm
          FROM (SELECT empresa_id, privada_id, calle_id, btrim(edificio) AS nombre, edificio_norm(edificio) AS norm, count(*) AS n
            FROM unidades WHERE edificio_norm(edificio) <> '' GROUP BY 1, 2, 3, 4, 5) x
          ORDER BY privada_id, calle_id, norm, n DESC, nombre;
        UPDATE unidades u SET edificio_id = e.id FROM edificios e
          WHERE e.privada_id = u.privada_id AND e.calle_id = u.calle_id AND e.nombre_norm = edificio_norm(u.edificio);
        SELECT count(*) INTO sueltas FROM unidades WHERE edificio_norm(edificio) <> '' AND edificio_id IS NULL;
        IF sueltas > 0 THEN RAISE EXCEPTION 'Quedaron % casas con edificio sin ligar: no se migra nada', sueltas USING ERRCODE = '55000'; END IF;
        ${HUELLA} INTO despues;
        IF antes <> despues THEN RAISE EXCEPTION 'La migración cambió datos de las casas: no se migra nada' USING ERRCODE = '55000'; END IF;
      END $$`);
    await q.query('ALTER TABLE calles ADD CONSTRAINT calles_colonia_id_fk FOREIGN KEY (privada_id, colonia_id) REFERENCES colonias (privada_id, id)');
    await q.query('ALTER TABLE unidades ADD CONSTRAINT unidades_edificio_fk FOREIGN KEY (privada_id, calle_id, edificio_id) REFERENCES edificios (privada_id, calle_id, id) ON UPDATE CASCADE');
    for (const t of [...TABLAS, 'colonias', 'edificios']) {
      await q.query(`ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY`);
      await q.query(`ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`);
    }
    await q.query('CREATE INDEX unidades_edificio_idx ON unidades (privada_id, calle_id, edificio_id)');
    // Quién vive en cada casa: la búsqueda pone primero las ocupadas y las listas dicen si una tiene residentes.
    await q.query('CREATE INDEX titulares_unidad_idx ON titulares (unidad_id) WHERE unidad_id IS NOT NULL');

    // Corre como quien escribe (la app), sin SECURITY DEFINER. No mira `estado`: mover un edificio en baja no debe crear otro activo.
    await q.query(`CREATE FUNCTION unidades_edificio_liga() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
      DECLARE norm text := edificio_norm(NEW.edificio);
      BEGIN
        IF coalesce(norm, '') = '' OR EXISTS (
          SELECT 1 FROM edificios e WHERE e.privada_id = NEW.privada_id AND e.calle_id = NEW.calle_id AND e.id = NEW.edificio_id AND e.nombre_norm = norm
        ) THEN RETURN NEW; END IF;
        INSERT INTO edificios (empresa_id, privada_id, calle_id, nombre, nombre_norm, creado_por)
          VALUES (NEW.empresa_id, NEW.privada_id, NEW.calle_id, btrim(NEW.edificio), norm, coalesce(NEW.actualizado_por, NEW.creado_por))
          ON CONFLICT (privada_id, calle_id, nombre_norm) WHERE estado = 'activa' DO NOTHING;
        SELECT e.id INTO NEW.edificio_id FROM edificios e
          WHERE e.privada_id = NEW.privada_id AND e.calle_id = NEW.calle_id AND e.nombre_norm = norm AND e.estado = 'activa';
        RETURN NEW;
      END $$`);
    await q.query('CREATE TRIGGER unidades_edificio_liga BEFORE INSERT OR UPDATE OF edificio, calle_id ON unidades FOR EACH ROW EXECUTE FUNCTION unidades_edificio_liga()');
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query('LOCK TABLE calles, unidades IN ACCESS EXCLUSIVE MODE');
    await q.query('DROP TRIGGER unidades_edificio_liga ON unidades');
    await q.query('DROP FUNCTION unidades_edificio_liga()');
    await q.query(`DO $$ BEGIN
      ALTER TABLE unidades NO FORCE ROW LEVEL SECURITY;
      ALTER TABLE colonias NO FORCE ROW LEVEL SECURITY;
      ALTER TABLE edificios NO FORCE ROW LEVEL SECURITY;
      IF EXISTS (SELECT 1 FROM colonias) OR EXISTS (SELECT 1 FROM edificios WHERE dentro_fraccionamiento IS NOT NULL) THEN
        RAISE EXCEPTION 'Ya hay colonias o edificios con datos nuevos: no se revierte la migración' USING ERRCODE = '55000';
      END IF;
      IF EXISTS (SELECT 1 FROM unidades GROUP BY privada_id, clave HAVING count(*) > 1) THEN
        RAISE EXCEPTION 'Hay casas activas y de baja con la misma clave: no se revierte la migración' USING ERRCODE = '55000';
      END IF;
      UPDATE unidades u SET edificio = e.nombre FROM edificios e WHERE e.id = u.edificio_id AND u.edificio IS DISTINCT FROM e.nombre;
      ALTER TABLE unidades FORCE ROW LEVEL SECURITY;
    END $$`);
    await q.query('DROP INDEX titulares_unidad_idx');
    await q.query('DROP INDEX unidades_edificio_idx');
    await q.query('ALTER TABLE unidades DROP CONSTRAINT unidades_edificio_fk');
    await q.query('DROP TABLE edificios'); // antes que la columna: su política la lee
    await q.query('ALTER TABLE unidades DROP COLUMN edificio_id');
    await q.query('DROP INDEX unidades_clave_uq');
    await q.query('CREATE UNIQUE INDEX unidades_clave_uq ON unidades (privada_id, clave)');
    await q.query('DROP INDEX calles_nombre_uq');
    await q.query('ALTER TABLE calles DROP COLUMN colonia_id'); // se lleva su llave
    await q.query("CREATE UNIQUE INDEX calles_nombre_uq ON calles (privada_id, nombre_norm) WHERE estado = 'activa'");
    await q.query('DROP TABLE colonias');
    await q.query('DROP FUNCTION edificio_norm(text)');
  }
}
