import { MigrationInterface, QueryRunner } from 'typeorm';
import { comoAcceso, definer } from '../sql-residente';

/**
 * Pre-registro por el residente (spec 051): la persona llena su alta en su celular y la caja la retoma con un código de 6 dígitos.
 * - `altas_en_espera`: `origen` dice quién la llena. En las de `residente`, `datos` es el borrador (celular, correo, vehículos…; nombre, tenencia y unidad
 *   siguen en sus columnas), `terminado_en` es cuando tocó Terminar y `tomado_*` es la sesión de la caja que la tiene. `tomado_sesion` va sin FK: las
 *   sesiones se borran. Al ligarla, cancelarla o purgarla, `datos` queda en nulo.
 * - `enlaces_pre_registro`: el enlace del QR. Del token solo se guarda su huella, que `keyloop_app` puede escribir pero no leer. Uno vivo por ancla.
 *   `codigo_huella`: la del código de 6 dígitos, único entre los vivos de la privada; el código sale del token y no se guarda. Con un millón de valores la
 *   huella se revierte: solo evita verlo a simple vista; lo que protege son la sesión, la privada y los topes.
 * - `pre_registro_resolver()`: lo único que se puede hacer con un token sin sesión. SECURITY DEFINER de `keyloop_acceso`; devuelve ids solo si el enlace
 *   no se canceló, la ancla sigue vigente, sin ligar y sin tomar, y quien lo creó sigue activo y con esa privada.
 * - `documentos_titular.enlace_registro_id`: lo subió la persona con ese enlace, no el usuario de `creado_por` (que es quien hizo el QR).
 * `down` falla con 55000 si ya hay pre-registros.
 */
const A = 'altas_en_espera';
const E = 'enlaces_pre_registro';
const D = 'documentos_titular';
const RESOLVER = 'pre_registro_resolver(text)';
const COLUMNAS = ["origen text NOT NULL DEFAULT 'caja'", 'datos jsonb', 'terminado_en timestamptz', 'tomado_por uuid', 'tomado_sesion uuid', 'tomado_en timestamptz'];
const RESTRICCIONES: Record<string, string> = {
  origen_ck: "CHECK (origen IN ('caja', 'residente'))",
  residente_ck: "CHECK (CASE origen WHEN 'residente' THEN tipo IN ('residente', 'proveedor', 'escolar') ELSE num_nonnulls(datos, terminado_en, tomado_por, tomado_sesion, tomado_en) = 0 END)",
  toma_ck: 'CHECK (num_nonnulls(tomado_por, tomado_sesion, tomado_en) IN (0, 3) AND (tomado_en IS NULL OR terminado_en IS NOT NULL))',
  datos_ck: 'CHECK (datos IS NULL OR titular_id IS NULL)',
  tomado_fk: 'FOREIGN KEY (empresa_id, tomado_por) REFERENCES usuarios (empresa_id, id)',
};
const purgada = (datos: string) => `CHECK (purgada_en IS NULL OR (nombre IS NULL AND unidad_id IS NULL${datos}))`;

export class PreRegistro1797280800000 implements MigrationInterface {
  name = 'PreRegistro1797280800000';

  public async up(q: QueryRunner): Promise<void> {
    for (const c of COLUMNAS) await q.query(`ALTER TABLE ${A} ADD COLUMN IF NOT EXISTS ${c}`);
    for (const [n, def] of [...Object.entries(RESTRICCIONES), ['purgada_ck', purgada(' AND datos IS NULL')]]) {
      await q.query(`ALTER TABLE ${A} DROP CONSTRAINT IF EXISTS ${A}_${n}`);
      await q.query(`ALTER TABLE ${A} ADD CONSTRAINT ${A}_${n} ${def}`);
    }

    await q.query(`CREATE TABLE IF NOT EXISTS ${E} (
      creado_en timestamptz NOT NULL DEFAULT now(), creado_por uuid NOT NULL, actualizado_en timestamptz NOT NULL DEFAULT now(), actualizado_por uuid,
      id uuid NOT NULL DEFAULT gen_random_uuid(), empresa_id uuid NOT NULL, privada_id uuid NOT NULL, alta_id uuid NOT NULL,
      token_sha256 text NOT NULL, expira_en timestamptz NOT NULL, abierto_en timestamptz, cancelado_en timestamptz, codigo_huella text, codigo_n int,
      CONSTRAINT ${E}_pk PRIMARY KEY (id),
      CONSTRAINT ${E}_token_uq UNIQUE (token_sha256),
      CONSTRAINT ${E}_privada_uq UNIQUE (privada_id, id),
      CONSTRAINT ${E}_token_ck CHECK (token_sha256 ~ '^[0-9a-f]{64}$'),
      CONSTRAINT ${E}_vida_ck CHECK (expira_en > creado_en),
      CONSTRAINT ${E}_codigo_ck CHECK ((codigo_huella IS NULL) = (codigo_n IS NULL) AND (codigo_huella IS NULL OR codigo_huella ~ '^[0-9a-f]{64}$')),
      CONSTRAINT ${E}_privada_fk FOREIGN KEY (empresa_id, privada_id) REFERENCES privadas (empresa_id, id),
      CONSTRAINT ${E}_alta_fk FOREIGN KEY (privada_id, alta_id) REFERENCES ${A} (privada_id, id),
      CONSTRAINT ${E}_creado_fk FOREIGN KEY (empresa_id, creado_por) REFERENCES usuarios (empresa_id, id))`);
    await q.query(`CREATE UNIQUE INDEX IF NOT EXISTS ${E}_vivo_uq ON ${E} (alta_id) WHERE cancelado_en IS NULL`);
    await q.query(`CREATE UNIQUE INDEX IF NOT EXISTS ${E}_codigo_uq ON ${E} (privada_id, codigo_huella) WHERE cancelado_en IS NULL AND codigo_huella IS NOT NULL`);
    // La caja consulta el estado cada pocos segundos, también cuando el enlace ya se canceló.
    await q.query(`CREATE INDEX IF NOT EXISTS ${E}_alta ON ${E} (alta_id, creado_en)`);
    await q.query(`ALTER TABLE ${E} ENABLE ROW LEVEL SECURITY`);
    await q.query(`ALTER TABLE ${E} FORCE ROW LEVEL SECURITY`);
    for (const p of ['aislamiento', 'acceso', 'residente_select', 'residente_insert', 'residente_update', 'residente_delete']) await q.query(`DROP POLICY IF EXISTS ${p} ON ${E}`);
    const operativa = 'empresa_id = app_empresa() AND privada_id = ANY(app_privadas())';
    await q.query(`CREATE POLICY aislamiento ON ${E} TO keyloop_app USING (${operativa}) WITH CHECK (${operativa})`);
    await q.query(`CREATE POLICY acceso ON ${E} FOR SELECT TO keyloop_acceso USING (true)`);
    const nada = 'NOT app_es_residente()';
    await q.query(`CREATE POLICY residente_select ON ${E} AS RESTRICTIVE FOR SELECT TO keyloop_app USING (${nada})`);
    await q.query(`CREATE POLICY residente_insert ON ${E} AS RESTRICTIVE FOR INSERT TO keyloop_app WITH CHECK (${nada})`);
    await q.query(`CREATE POLICY residente_update ON ${E} AS RESTRICTIVE FOR UPDATE TO keyloop_app USING (${nada}) WITH CHECK (${nada})`);
    await q.query(`CREATE POLICY residente_delete ON ${E} AS RESTRICTIVE FOR DELETE TO keyloop_app USING (${nada})`);
    // Sin la huella del token al leer; y de lo escrito solo cambian estas columnas.
    await q.query(`GRANT SELECT (creado_en, creado_por, actualizado_en, actualizado_por, id, empresa_id, privada_id, alta_id, expira_en, abierto_en, cancelado_en, codigo_huella, codigo_n) ON ${E} TO keyloop_app`);
    await q.query(`GRANT INSERT, UPDATE (abierto_en, cancelado_en, codigo_huella, codigo_n, actualizado_en, actualizado_por) ON ${E} TO keyloop_app`);
    await q.query(`GRANT SELECT (id, empresa_id, privada_id, alta_id, creado_por, token_sha256, cancelado_en) ON ${E} TO keyloop_acceso`);
    await q.query(`GRANT SELECT (tomado_sesion) ON ${A} TO keyloop_acceso`);

    await comoAcceso(q, async () => {
      await q.query(`DROP FUNCTION IF EXISTS ${RESOLVER}`);
      await q.query(`CREATE FUNCTION pre_registro_resolver(p_token_sha text)
        RETURNS TABLE (enlace_id uuid, empresa_id uuid, privada_id uuid, alta_id uuid, usuario_id uuid) STABLE ${definer} AS $$
        #variable_conflict use_column
        BEGIN
          RETURN QUERY SELECT e.id, e.empresa_id, e.privada_id, e.alta_id, e.creado_por FROM ${E} e
            JOIN usuarios u ON u.id = e.creado_por AND u.activo
            JOIN ${A} a ON a.id = e.alta_id AND a.titular_id IS NULL AND a.tomado_sesion IS NULL AND a.expira_en > now()
            WHERE e.token_sha256 = p_token_sha AND e.cancelado_en IS NULL AND e.privada_id = ANY(acceso_privadas_permitidas(e.creado_por));
        END $$`);
    });
    await q.query(`REVOKE ALL ON FUNCTION ${RESOLVER} FROM PUBLIC`);
    await q.query(`GRANT EXECUTE ON FUNCTION ${RESOLVER} TO keyloop_app`);

    await q.query(`ALTER TABLE ${D} ADD COLUMN IF NOT EXISTS enlace_registro_id uuid`);
    for (const c of ['enlace_registro_fk', 'enlace_registro_ck']) await q.query(`ALTER TABLE ${D} DROP CONSTRAINT IF EXISTS ${D}_${c}`);
    await q.query(`ALTER TABLE ${D} ADD CONSTRAINT ${D}_enlace_registro_fk FOREIGN KEY (privada_id, enlace_registro_id) REFERENCES ${E} (privada_id, id)`);
    await q.query(`ALTER TABLE ${D} ADD CONSTRAINT ${D}_enlace_registro_ck CHECK (enlace_registro_id IS NULL OR alta_id IS NOT NULL)`);
  }

  public async down(q: QueryRunner): Promise<void> {
    // Con FORCE el dueño no ve filas: se quita para comprobar, en el mismo DO (si falla, se revierte con él).
    await q.query(`DO $$ DECLARE hay boolean; BEGIN
      IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = '${A}' AND column_name = 'origen') THEN
        EXECUTE 'ALTER TABLE ${A} NO FORCE ROW LEVEL SECURITY';
        EXECUTE 'SELECT EXISTS (SELECT 1 FROM ${A} WHERE origen = ''residente'')' INTO hay;
        IF hay THEN RAISE EXCEPTION 'Hay pre-registros: no se revierte la migración' USING ERRCODE = '55000'; END IF;
        EXECUTE 'ALTER TABLE ${A} FORCE ROW LEVEL SECURITY';
        EXECUTE 'REVOKE SELECT (tomado_sesion) ON ${A} FROM keyloop_acceso';
      END IF;
    END $$`);
    await comoAcceso(q, async () => {
      await q.query(`DROP FUNCTION IF EXISTS ${RESOLVER}`);
    });
    for (const c of ['enlace_registro_ck', 'enlace_registro_fk']) await q.query(`ALTER TABLE ${D} DROP CONSTRAINT IF EXISTS ${D}_${c}`);
    await q.query(`ALTER TABLE ${D} DROP COLUMN IF EXISTS enlace_registro_id`);
    await q.query(`DROP TABLE IF EXISTS ${E}`);
    for (const n of [...Object.keys(RESTRICCIONES), 'purgada_ck']) await q.query(`ALTER TABLE ${A} DROP CONSTRAINT IF EXISTS ${A}_${n}`);
    for (const c of COLUMNAS) await q.query(`ALTER TABLE ${A} DROP COLUMN IF EXISTS ${c.split(' ')[0]}`);
    await q.query(`ALTER TABLE ${A} ADD CONSTRAINT ${A}_purgada_ck ${purgada('')}`);
  }
}
