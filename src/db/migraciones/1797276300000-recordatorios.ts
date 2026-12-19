import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Recordatorios de pago por WhatsApp (spec 021, T-2). Escrita a mano e idempotente (IF [NOT] EXISTS, DROP antes de cada CHECK o
 * política); `down` es simétrico y falla si ya hay envíos (no borra en silencio a quién se le avisó).
 * - `privadas`: `recordatorios_activos` (apagado), `recordatorios_hora` (9, de 6 a 20 en la hora de la privada),
 *   `aviso_vence_dias` (3: aviso 1, días antes del vencimiento), `aviso_plazo_activo` (apagado) y `aviso_plazo_dias` (2: aviso 2,
 *   días antes del último día de pago). Sin tope diario (decisión del Chief, Q5). `copiar_configuracion` no se toca: una privada
 *   nueva arranca con los valores por omisión (recordatorios apagados).
 * - `avisos_whatsapp`: el consentimiento (opt-in) por titular, con el celular con el que se dio. Solo vale mientras ese celular sea
 *   el del titular (AC-14): cambiar el celular lo deja sin efecto sin tocar esta fila. El residente lee y escribe solo el suyo.
 * - `recordatorios_envios`: un aviso por titular, periodo y tipo (UNIQUE, idempotencia del job). Estados `enviando` (reservado),
 *   `enviado`, `fallido` (se reintenta) e `incierto` (timeout: nunca se reintenta).
 * - `recordatorios_corridas`: una corrida por privada y día local (UNIQUE privada + fecha), con su resumen (enviados, fallidos,
 *   inciertos, sin celular, sin consentimiento). Mientras `terminada_en` sea nulo, la corrida de ese día se retoma en lugar de
 *   crear otra (el job corre cada hora).
 * - Las tres tablas: RLS `ENABLE` + `FORCE`, política `aislamiento` para `keyloop_app` y las 4 `residente_*` AS RESTRICTIVE.
 * - `bitacora_autor_sistema_ck` admite `'recordatorios'` (el autor de las entradas que escribe el job).
 */
const OPERATIVA = 'empresa_id = app_empresa() AND privada_id = ANY(app_privadas())';
const NADA = 'NOT app_es_residente()';
const SOLO_EL_SUYO = 'NOT app_es_residente() OR titular_id = app_titular()';
/** En orden de borrado: los envíos apuntan a las corridas. */
const TABLAS = ['recordatorios_envios', 'recordatorios_corridas', 'avisos_whatsapp'];

const CHECKS_PRIVADAS: [string, string][] = [
  ['privadas_recordatorios_hora_ck', 'recordatorios_hora BETWEEN 6 AND 20'],
  ['privadas_aviso_vence_dias_ck', 'aviso_vence_dias BETWEEN 0 AND 15'],
  ['privadas_aviso_plazo_dias_ck', 'aviso_plazo_dias BETWEEN 0 AND 15'],
];

/** Política `aislamiento` y las 4 restrictivas del residente (patrón `1795733700000-residentes`). */
async function politicas(q: QueryRunner, tabla: string, residenteLee: string, residenteEscribe: string): Promise<void> {
  await q.query(`ALTER TABLE ${tabla} ENABLE ROW LEVEL SECURITY`);
  await q.query(`ALTER TABLE ${tabla} FORCE ROW LEVEL SECURITY`);
  await q.query(`DROP POLICY IF EXISTS aislamiento ON ${tabla}`);
  await q.query(`CREATE POLICY aislamiento ON ${tabla} TO keyloop_app USING (${OPERATIVA}) WITH CHECK (${OPERATIVA})`);
  for (const p of ['select', 'insert', 'update', 'delete']) await q.query(`DROP POLICY IF EXISTS residente_${p} ON ${tabla}`);
  await q.query(`CREATE POLICY residente_select ON ${tabla} AS RESTRICTIVE FOR SELECT TO keyloop_app USING (${residenteLee})`);
  await q.query(`CREATE POLICY residente_insert ON ${tabla} AS RESTRICTIVE FOR INSERT TO keyloop_app WITH CHECK (${residenteEscribe})`);
  await q.query(`CREATE POLICY residente_update ON ${tabla} AS RESTRICTIVE FOR UPDATE TO keyloop_app USING (${residenteEscribe}) WITH CHECK (${residenteEscribe})`);
  await q.query(`CREATE POLICY residente_delete ON ${tabla} AS RESTRICTIVE FOR DELETE TO keyloop_app USING (${NADA})`);
}

export class Recordatorios1797276300000 implements MigrationInterface {
  name = 'Recordatorios1797276300000';

  public async up(q: QueryRunner): Promise<void> {
    // --- privadas ---
    await q.query(`ALTER TABLE privadas
      ADD COLUMN IF NOT EXISTS recordatorios_activos boolean NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS recordatorios_hora integer NOT NULL DEFAULT 9,
      ADD COLUMN IF NOT EXISTS aviso_vence_dias integer NOT NULL DEFAULT 3,
      ADD COLUMN IF NOT EXISTS aviso_plazo_activo boolean NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS aviso_plazo_dias integer NOT NULL DEFAULT 2`);
    for (const [nombre, regla] of CHECKS_PRIVADAS) {
      await q.query(`ALTER TABLE privadas DROP CONSTRAINT IF EXISTS ${nombre}`);
      await q.query(`ALTER TABLE privadas ADD CONSTRAINT ${nombre} CHECK (${regla})`);
    }

    // --- avisos_whatsapp (consentimiento) ---
    await q.query(`CREATE TABLE IF NOT EXISTS avisos_whatsapp (
      creado_en timestamptz NOT NULL DEFAULT now(), creado_por uuid, actualizado_en timestamptz NOT NULL DEFAULT now(), actualizado_por uuid,
      empresa_id uuid NOT NULL, privada_id uuid NOT NULL, titular_id uuid NOT NULL,
      celular text NOT NULL, acepta boolean NOT NULL, origen text NOT NULL, cuenta_residente_id uuid,
      CONSTRAINT avisos_whatsapp_pk PRIMARY KEY (titular_id),
      CONSTRAINT avisos_whatsapp_privada_fk FOREIGN KEY (empresa_id, privada_id) REFERENCES privadas (empresa_id, id),
      CONSTRAINT avisos_whatsapp_titular_id_fk FOREIGN KEY (privada_id, titular_id) REFERENCES titulares (privada_id, id),
      CONSTRAINT avisos_whatsapp_celular_ck CHECK (celular ~ '^[0-9]{10}$'),
      CONSTRAINT avisos_whatsapp_origen_ck CHECK (origen IN ('caja', 'portal')),
      -- Desde el portal lo cambia la cuenta del residente; desde la caja, un usuario (actualizado_por).
      CONSTRAINT avisos_whatsapp_autor_ck CHECK ((origen = 'portal') = (cuenta_residente_id IS NOT NULL)))`);
    await q.query('GRANT SELECT, INSERT, UPDATE ON avisos_whatsapp TO keyloop_app');
    await politicas(q, 'avisos_whatsapp', SOLO_EL_SUYO, SOLO_EL_SUYO);

    // --- recordatorios_corridas ---
    await q.query(`CREATE TABLE IF NOT EXISTS recordatorios_corridas (
      id uuid NOT NULL DEFAULT gen_random_uuid(), empresa_id uuid NOT NULL, privada_id uuid NOT NULL,
      fecha date NOT NULL, iniciada_en timestamptz NOT NULL DEFAULT now(), terminada_en timestamptz,
      enviados integer NOT NULL DEFAULT 0, fallidos integer NOT NULL DEFAULT 0, inciertos integer NOT NULL DEFAULT 0,
      sin_celular integer NOT NULL DEFAULT 0, sin_consentimiento integer NOT NULL DEFAULT 0,
      CONSTRAINT recordatorios_corridas_pk PRIMARY KEY (id),
      CONSTRAINT recordatorios_corridas_privada_id_uq UNIQUE (privada_id, id),
      CONSTRAINT recordatorios_corridas_privada_fecha_uq UNIQUE (privada_id, fecha),
      CONSTRAINT recordatorios_corridas_privada_fk FOREIGN KEY (empresa_id, privada_id) REFERENCES privadas (empresa_id, id),
      CONSTRAINT recordatorios_corridas_conteos_ck CHECK (enviados >= 0 AND fallidos >= 0 AND inciertos >= 0 AND sin_celular >= 0 AND sin_consentimiento >= 0))`);
    await q.query('GRANT SELECT, INSERT, UPDATE ON recordatorios_corridas TO keyloop_app');
    await politicas(q, 'recordatorios_corridas', NADA, NADA);

    // --- recordatorios_envios ---
    await q.query(`CREATE TABLE IF NOT EXISTS recordatorios_envios (
      creado_en timestamptz NOT NULL DEFAULT now(), actualizado_en timestamptz NOT NULL DEFAULT now(),
      id uuid NOT NULL DEFAULT gen_random_uuid(), empresa_id uuid NOT NULL, privada_id uuid NOT NULL, titular_id uuid NOT NULL,
      corrida_id uuid, tipo text NOT NULL, periodo date NOT NULL, celular text NOT NULL, estado text NOT NULL DEFAULT 'enviando',
      intentos integer NOT NULL DEFAULT 1, wamid text, error text, enviado_en timestamptz,
      CONSTRAINT recordatorios_envios_pk PRIMARY KEY (id),
      CONSTRAINT recordatorios_envios_uq UNIQUE (titular_id, periodo, tipo),
      CONSTRAINT recordatorios_envios_privada_fk FOREIGN KEY (empresa_id, privada_id) REFERENCES privadas (empresa_id, id),
      CONSTRAINT recordatorios_envios_titular_id_fk FOREIGN KEY (privada_id, titular_id) REFERENCES titulares (privada_id, id),
      CONSTRAINT recordatorios_envios_corrida_id_fk FOREIGN KEY (privada_id, corrida_id) REFERENCES recordatorios_corridas (privada_id, id),
      CONSTRAINT recordatorios_envios_tipo_ck CHECK (tipo IN ('vence', 'plazo')),
      CONSTRAINT recordatorios_envios_periodo_ck CHECK (extract(day FROM periodo) = 1),
      CONSTRAINT recordatorios_envios_celular_ck CHECK (celular ~ '^[0-9]{10}$'),
      CONSTRAINT recordatorios_envios_estado_ck CHECK (estado IN ('enviando', 'enviado', 'fallido', 'incierto')),
      CONSTRAINT recordatorios_envios_intentos_ck CHECK (intentos >= 1),
      CONSTRAINT recordatorios_envios_enviado_ck CHECK ((estado = 'enviado') = (enviado_en IS NOT NULL)))`);
    // El resumen del panel cuenta por privada y día; el job busca los fallidos por reintentar.
    await q.query('CREATE INDEX IF NOT EXISTS recordatorios_envios_privada ON recordatorios_envios (privada_id, creado_en)');
    await q.query('GRANT SELECT, INSERT, UPDATE ON recordatorios_envios TO keyloop_app');
    await politicas(q, 'recordatorios_envios', NADA, NADA);

    // --- bitácora ---
    await q.query('ALTER TABLE bitacora DROP CONSTRAINT IF EXISTS bitacora_autor_sistema_ck');
    await q.query("ALTER TABLE bitacora ADD CONSTRAINT bitacora_autor_sistema_ck CHECK (autor_sistema IS NULL OR autor_sistema IN ('migracion', 'recordatorios'))");
  }

  public async down(q: QueryRunner): Promise<void> {
    // Con FORCE el dueño no ve filas (no tiene política): se quita para que la comprobación vea los datos reales. En un solo DO: si
    // falla, el NO FORCE se revierte con ella.
    await q.query(`DO $$ BEGIN
      IF to_regclass('recordatorios_envios') IS NOT NULL THEN
        EXECUTE 'ALTER TABLE recordatorios_envios NO FORCE ROW LEVEL SECURITY';
        IF EXISTS (SELECT 1 FROM recordatorios_envios) THEN
          RAISE EXCEPTION 'Hay envíos de recordatorios: no se revierte la migración de recordatorios' USING ERRCODE = '55000';
        END IF;
      END IF;
      EXECUTE 'ALTER TABLE bitacora NO FORCE ROW LEVEL SECURITY';
      IF EXISTS (SELECT 1 FROM bitacora WHERE autor_sistema = 'recordatorios') THEN
        RAISE EXCEPTION 'Hay entradas de bitácora de los recordatorios: no se revierte la migración de recordatorios' USING ERRCODE = '55000';
      END IF;
      EXECUTE 'ALTER TABLE bitacora FORCE ROW LEVEL SECURITY';
    END $$`);
    await q.query('ALTER TABLE bitacora DROP CONSTRAINT IF EXISTS bitacora_autor_sistema_ck');
    await q.query("ALTER TABLE bitacora ADD CONSTRAINT bitacora_autor_sistema_ck CHECK (autor_sistema IS NULL OR autor_sistema IN ('migracion'))");
    // Las políticas, índices, CHECKs y GRANT se van con cada tabla.
    for (const t of TABLAS) await q.query(`DROP TABLE IF EXISTS ${t}`);
    for (const [nombre] of CHECKS_PRIVADAS) await q.query(`ALTER TABLE privadas DROP CONSTRAINT IF EXISTS ${nombre}`);
    await q.query(`ALTER TABLE privadas
      DROP COLUMN IF EXISTS aviso_plazo_dias, DROP COLUMN IF EXISTS aviso_plazo_activo, DROP COLUMN IF EXISTS aviso_vence_dias,
      DROP COLUMN IF EXISTS recordatorios_hora, DROP COLUMN IF EXISTS recordatorios_activos`);
  }
}
