import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Historial del consentimiento de avisos por WhatsApp (SCRUM-85, etapa 8a). `avisos_whatsapp` guarda una fila por titular que se reescribe, y se
 * perdía cuándo aceptó o retiró. No borra ni cambia ninguna fila que ya exista.
 * - `consentimientos_whatsapp`: una fila por decisión; la vigente es la de `numero` mayor. Solo altas: la app no tiene UPDATE ni DELETE, y un
 *   trigger rechaza el UPDATE también al dueño. El superusuario sí puede borrarlas (`scripts/limpieza-privada.sql`).
 * - La llena el trigger `avisos_whatsapp_historial` con lo que el código ya escribe en `avisos_whatsapp`, así que la API anterior también deja
 *   historial. Corre como quien escribe, sin SECURITY DEFINER: con FORCE RLS el dueño no ve filas. Es AFTER: en un ON CONFLICT, un BEFORE INSERT
 *   correría también para la fila que ya existía. Reescribir la misma decisión (misma fecha y autor) no agrega otra fila.
 * - Relleno: la decisión vigente de cada titular, con su fecha. Las anteriores no se inventan.
 * `down` falla con 55000 si hay algo que no se pueda reconstruir desde `avisos_whatsapp`.
 */
const C = 'consentimientos_whatsapp';
const NADA = 'NOT app_es_residente()';
const SOLO_EL_SUYO = 'NOT app_es_residente() OR titular_id = app_titular()';
const OPERATIVA = 'empresa_id = app_empresa() AND privada_id = ANY(app_privadas())';
/** La fila `a` de `avisos_whatsapp` (o NEW) y la `c` del historial son la misma decisión. */
const misma = (a: string): string =>
  `(c.celular, c.acepta, c.origen, c.usuario_id, c.cuenta_residente_id, c.en) IS NOT DISTINCT FROM (${a}.celular, ${a}.acepta, ${a}.origen, ${a}.actualizado_por, ${a}.cuenta_residente_id, ${a}.actualizado_en)`;
const COLUMNAS = 'empresa_id, privada_id, titular_id, celular, acepta, origen, usuario_id, cuenta_residente_id, en';
const valores = (a: string): string => ['empresa_id', 'privada_id', 'titular_id', 'celular', 'acepta', 'origen', 'actualizado_por', 'cuenta_residente_id', 'actualizado_en'].map((x) => `${a}.${x}`).join(', ');

export class ConsentimientosWhatsapp1797281600000 implements MigrationInterface {
  name = 'ConsentimientosWhatsapp1797281600000';

  public async up(q: QueryRunner): Promise<void> {
    // `cuenta_residente_id` va sin llave, como en `avisos_whatsapp`: la persona puede eliminar su cuenta y la decisión se conserva.
    await q.query(`CREATE TABLE IF NOT EXISTS ${C} (
      id uuid NOT NULL DEFAULT gen_random_uuid(), numero bigint GENERATED ALWAYS AS IDENTITY,
      empresa_id uuid NOT NULL, privada_id uuid NOT NULL, titular_id uuid NOT NULL,
      celular text NOT NULL, acepta boolean NOT NULL, origen text NOT NULL, usuario_id uuid, cuenta_residente_id uuid, en timestamptz NOT NULL,
      CONSTRAINT ${C}_pk PRIMARY KEY (id),
      CONSTRAINT ${C}_privada_fk FOREIGN KEY (empresa_id, privada_id) REFERENCES privadas (empresa_id, id),
      CONSTRAINT ${C}_titular_id_fk FOREIGN KEY (privada_id, titular_id) REFERENCES titulares (privada_id, id),
      CONSTRAINT ${C}_celular_ck CHECK (celular ~ '^[0-9]{10}$'),
      CONSTRAINT ${C}_origen_ck CHECK (origen IN ('caja', 'portal')),
      CONSTRAINT ${C}_autor_ck CHECK ((origen = 'portal') = (cuenta_residente_id IS NOT NULL)))`);
    await q.query(`CREATE INDEX IF NOT EXISTS ${C}_titular ON ${C} (titular_id, numero DESC)`);
    await q.query(`GRANT SELECT, INSERT ON ${C} TO keyloop_app`);
    await q.query(`ALTER TABLE ${C} ENABLE ROW LEVEL SECURITY`);
    for (const p of ['aislamiento', 'residente_select', 'residente_insert', 'residente_update', 'residente_delete']) await q.query(`DROP POLICY IF EXISTS ${p} ON ${C}`);
    await q.query(`CREATE POLICY aislamiento ON ${C} TO keyloop_app USING (${OPERATIVA}) WITH CHECK (${OPERATIVA})`);
    await q.query(`CREATE POLICY residente_select ON ${C} AS RESTRICTIVE FOR SELECT TO keyloop_app USING (${SOLO_EL_SUYO})`);
    await q.query(`CREATE POLICY residente_insert ON ${C} AS RESTRICTIVE FOR INSERT TO keyloop_app WITH CHECK (${SOLO_EL_SUYO})`);
    await q.query(`CREATE POLICY residente_update ON ${C} AS RESTRICTIVE FOR UPDATE TO keyloop_app USING (${NADA}) WITH CHECK (${NADA})`);
    await q.query(`CREATE POLICY residente_delete ON ${C} AS RESTRICTIVE FOR DELETE TO keyloop_app USING (${NADA})`);

    await q.query(`CREATE OR REPLACE FUNCTION ${C}_fija() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
      BEGIN
        RAISE EXCEPTION 'Una decisión sobre los avisos no se cambia: se registra otra' USING ERRCODE = '42501';
      END $$`);
    await q.query(`DROP TRIGGER IF EXISTS ${C}_fija ON ${C}`);
    await q.query(`CREATE TRIGGER ${C}_fija BEFORE UPDATE ON ${C} FOR EACH ROW EXECUTE FUNCTION ${C}_fija()`);

    // La fila de `avisos_whatsapp` está bloqueada por quien la escribe: dos decisiones del mismo titular entran una después de la otra.
    await q.query(`CREATE OR REPLACE FUNCTION avisos_whatsapp_historial() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM (SELECT * FROM ${C} WHERE titular_id = NEW.titular_id ORDER BY numero DESC LIMIT 1) c WHERE ${misma('NEW')}) THEN
          INSERT INTO ${C} (${COLUMNAS}) VALUES (${valores('NEW')});
        END IF;
        RETURN NULL;
      END $$`);
    await q.query('DROP TRIGGER IF EXISTS avisos_whatsapp_historial ON avisos_whatsapp');
    await q.query('CREATE TRIGGER avisos_whatsapp_historial AFTER INSERT OR UPDATE ON avisos_whatsapp FOR EACH ROW EXECUTE FUNCTION avisos_whatsapp_historial()');

    // Relleno, después del trigger: su candado detiene las escrituras y ninguna decisión se queda fuera. Con FORCE el dueño no ve filas.
    await q.query(`DO $$ BEGIN
      ALTER TABLE avisos_whatsapp NO FORCE ROW LEVEL SECURITY;
      ALTER TABLE ${C} NO FORCE ROW LEVEL SECURITY;
      INSERT INTO ${C} (${COLUMNAS})
        SELECT ${valores('a')} FROM avisos_whatsapp a
        WHERE NOT EXISTS (SELECT 1 FROM (SELECT * FROM ${C} h WHERE h.titular_id = a.titular_id ORDER BY h.numero DESC LIMIT 1) c WHERE ${misma('a')})
        ORDER BY a.actualizado_en, a.titular_id;
    END $$`);
    await q.query('ALTER TABLE avisos_whatsapp FORCE ROW LEVEL SECURITY');
    await q.query(`ALTER TABLE ${C} FORCE ROW LEVEL SECURITY`);
    // Al final y sin validar lo anterior: `avisos_whatsapp.actualizado_por` no tiene llave, y un autor que no exista no debe impedir que la API arranque.
    await q.query(`ALTER TABLE ${C} DROP CONSTRAINT IF EXISTS ${C}_usuario_fk`);
    await q.query(`ALTER TABLE ${C} ADD CONSTRAINT ${C}_usuario_fk FOREIGN KEY (empresa_id, usuario_id) REFERENCES usuarios (empresa_id, id) NOT VALID`);
  }

  public async down(q: QueryRunner): Promise<void> {
    // En un solo DO: si falla, el NO FORCE se revierte con él.
    await q.query(`DO $$ BEGIN
      IF to_regclass('public.${C}') IS NOT NULL THEN
        ALTER TABLE avisos_whatsapp NO FORCE ROW LEVEL SECURITY;
        ALTER TABLE ${C} NO FORCE ROW LEVEL SECURITY;
        IF EXISTS (SELECT 1 FROM ${C} GROUP BY titular_id HAVING count(*) > 1)
          OR EXISTS (SELECT 1 FROM ${C} c WHERE NOT EXISTS (SELECT 1 FROM avisos_whatsapp a WHERE a.titular_id = c.titular_id AND ${misma('a')})) THEN
          RAISE EXCEPTION 'Hay decisiones anteriores sobre los avisos por WhatsApp: no se revierte la migración' USING ERRCODE = '55000';
        END IF;
        ALTER TABLE avisos_whatsapp FORCE ROW LEVEL SECURITY;
      END IF;
    END $$`);
    await q.query('DROP TRIGGER IF EXISTS avisos_whatsapp_historial ON avisos_whatsapp');
    await q.query('DROP FUNCTION IF EXISTS avisos_whatsapp_historial()');
    await q.query(`DROP TABLE IF EXISTS ${C}`);
    await q.query(`DROP FUNCTION IF EXISTS ${C}_fija()`);
  }
}
