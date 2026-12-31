import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Calendario de cobro de cada privada (SCRUM-92). Solo agrega: sin filas, o con `aplica_desde` nulo, el corte sigue siendo el fijo.
 * - `calendarios_cobro`: una fila por privada; `aplica_desde` (día 1) es el primer periodo cuyo corte se recorre. `version` detecta a dos personas a la vez.
 * - `calendario_dias`: los días marcados. `inhabil`: la oficina no abre; `posponer`: abre, pero ese día no se hace corte (solo de lunes a jueves: los demás nunca lo hay). Quitar uno es llenar `retirado_en`; lo demás no cambia (GRANT por columnas). Los domingos no se guardan.
 * - Escribe solo el administrador (42501 a los demás). El residente SÍ lee las dos en su privada: el portal calcula su fecha con su propio acceso.
 * - `copiar_configuracion` copia desde cuándo aplica y los días de hoy en adelante, sin las notas. Se parcha sobre la definición vigente; si el texto
 *   esperado no está, la migración falla.
 * `down` falla con 55000 si hay calendarios: se perderían días capturados.
 */
const TABLAS = ['calendario_dias', 'calendarios_cobro'];
const ANTES = 'FROM descuentos WHERE privada_id = origen;';
const COPIA = `
        INSERT INTO calendarios_cobro (empresa_id, privada_id, aplica_desde)
          SELECT empresa_id, destino, aplica_desde FROM calendarios_cobro WHERE privada_id = origen;
        INSERT INTO calendario_dias (empresa_id, privada_id, fecha, tipo, motivo)
          SELECT d.empresa_id, destino, d.fecha, d.tipo, d.motivo FROM calendario_dias d JOIN privadas o ON o.id = d.privada_id
          WHERE d.privada_id = origen AND d.retirado_en IS NULL AND d.fecha >= (now() AT TIME ZONE o.zona_horaria)::date;`;

async function parcharCopia(q: QueryRunner, de: string, a: string): Promise<void> {
  const [{ def }]: { def: string }[] = await q.query("SELECT pg_get_functiondef('copiar_configuracion(uuid, uuid)'::regprocedure) AS def");
  if (def.split(de).length !== 2) throw new Error('copiar_configuracion no tiene el texto esperado');
  await q.query(def.replace(de, () => a));
}

export class CalendarioCobro1797282200000 implements MigrationInterface {
  name = 'CalendarioCobro1797282200000';

  public async up(q: QueryRunner): Promise<void> {
    const comunes = `creado_en timestamptz NOT NULL DEFAULT now(), creado_por uuid, actualizado_en timestamptz NOT NULL DEFAULT now(), actualizado_por uuid,
      id uuid NOT NULL DEFAULT gen_random_uuid(), empresa_id uuid NOT NULL, privada_id uuid NOT NULL`;
    await q.query(`CREATE TABLE calendarios_cobro (${comunes},
      aplica_desde date, version int NOT NULL DEFAULT 1, notas text,
      CONSTRAINT calendarios_cobro_pk PRIMARY KEY (id),
      CONSTRAINT calendarios_cobro_privada_uq UNIQUE (privada_id),
      CONSTRAINT calendarios_cobro_empresa_privada_uq UNIQUE (empresa_id, privada_id),
      CONSTRAINT calendarios_cobro_privada_fk FOREIGN KEY (empresa_id, privada_id) REFERENCES privadas (empresa_id, id),
      CONSTRAINT calendarios_cobro_creado_por_fk FOREIGN KEY (empresa_id, creado_por) REFERENCES usuarios (empresa_id, id),
      CONSTRAINT calendarios_cobro_actualizado_por_fk FOREIGN KEY (empresa_id, actualizado_por) REFERENCES usuarios (empresa_id, id),
      CONSTRAINT calendarios_cobro_aplica_ck CHECK (extract(day FROM aplica_desde) = 1),
      CONSTRAINT calendarios_cobro_notas_ck CHECK (char_length(notas) BETWEEN 1 AND 600))`);
    await q.query(`CREATE TABLE calendario_dias (${comunes},
      fecha date NOT NULL, tipo text NOT NULL DEFAULT 'inhabil', motivo text, retirado_en timestamptz, retirado_por uuid,
      CONSTRAINT calendario_dias_pk PRIMARY KEY (id),
      CONSTRAINT calendario_dias_calendario_fk FOREIGN KEY (empresa_id, privada_id) REFERENCES calendarios_cobro (empresa_id, privada_id),
      CONSTRAINT calendario_dias_creado_por_fk FOREIGN KEY (empresa_id, creado_por) REFERENCES usuarios (empresa_id, id),
      CONSTRAINT calendario_dias_retirado_por_fk FOREIGN KEY (empresa_id, retirado_por) REFERENCES usuarios (empresa_id, id),
      CONSTRAINT calendario_dias_domingo_ck CHECK (extract(isodow FROM fecha) <> 7),
      CONSTRAINT calendario_dias_tipo_ck CHECK (tipo IN ('inhabil', 'posponer')),
      CONSTRAINT calendario_dias_posponer_ck CHECK (tipo <> 'posponer' OR extract(isodow FROM fecha) <= 4),
      CONSTRAINT calendario_dias_motivo_ck CHECK (char_length(motivo) BETWEEN 1 AND 60),
      CONSTRAINT calendario_dias_retirado_ck CHECK ((retirado_en IS NULL) = (retirado_por IS NULL)))`);
    await q.query('CREATE UNIQUE INDEX calendario_dias_fecha_uq ON calendario_dias (privada_id, fecha) WHERE retirado_en IS NULL');
    await q.query('GRANT SELECT, INSERT, UPDATE (aplica_desde, version, notas, actualizado_en, actualizado_por) ON calendarios_cobro TO keyloop_app');
    await q.query('GRANT SELECT, INSERT, UPDATE (retirado_en, retirado_por, actualizado_en, actualizado_por) ON calendario_dias TO keyloop_app');
    const operativa = 'empresa_id = app_empresa() AND privada_id = ANY(app_privadas())';
    const nada = 'NOT app_es_residente()';
    for (const t of TABLAS) {
      await q.query(`ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY`);
      await q.query(`ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`);
      await q.query(`CREATE POLICY aislamiento ON ${t} TO keyloop_app USING (${operativa}) WITH CHECK (${operativa})`);
      await q.query(`CREATE POLICY solo_administrador_alta ON ${t} AS RESTRICTIVE FOR INSERT TO keyloop_app WITH CHECK (app_es_administrador())`);
      // USING (true): a quien no es administrador el UPDATE le falla (42501) en vez de no encontrar la fila.
      await q.query(`CREATE POLICY solo_administrador_cambio ON ${t} AS RESTRICTIVE FOR UPDATE TO keyloop_app USING (true) WITH CHECK (app_es_administrador())`);
      // Excepción: el residente lee (`aislamiento` ya lo limita a su privada, como en `privadas`).
      await q.query(`CREATE POLICY residente_select ON ${t} AS RESTRICTIVE FOR SELECT TO keyloop_app USING (true)`);
      await q.query(`CREATE POLICY residente_insert ON ${t} AS RESTRICTIVE FOR INSERT TO keyloop_app WITH CHECK (${nada})`);
      await q.query(`CREATE POLICY residente_update ON ${t} AS RESTRICTIVE FOR UPDATE TO keyloop_app USING (true) WITH CHECK (${nada})`);
      await q.query(`CREATE POLICY residente_delete ON ${t} AS RESTRICTIVE FOR DELETE TO keyloop_app USING (${nada})`);
    }
    await parcharCopia(q, ANTES, `${ANTES}${COPIA}`);
  }

  public async down(q: QueryRunner): Promise<void> {
    // Con FORCE el dueño no ve filas: se quita para comprobar, en el mismo DO (si falla, se revierte con él).
    await q.query(`DO $$ BEGIN
      ALTER TABLE calendarios_cobro NO FORCE ROW LEVEL SECURITY;
      IF EXISTS (SELECT 1 FROM calendarios_cobro) THEN
        RAISE EXCEPTION 'Hay calendarios de cobro guardados: no se revierte la migración' USING ERRCODE = '55000';
      END IF;
    END $$`);
    await parcharCopia(q, COPIA, '');
    for (const t of TABLAS) await q.query(`DROP TABLE ${t}`);
  }
}
