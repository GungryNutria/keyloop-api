import { MigrationInterface, QueryRunner } from 'typeorm';
import { comoAcceso, definer, funciones, permisos } from '../sql-residente';

/**
 * Escrita a mano (SCRUM-84): la cuenta del portal se liga al titular por id y no por su celular. El celular queda para entrar y para ligar la
 * primera vez.
 *
 * - `cuentas_titulares`: una liga por titular. La app no la ve: solo las funciones de `keyloop_acceso`. Se rellena con los residentes activos que
 *   hoy tienen el celular de cada cuenta.
 * - Dos disparadores ligan la primera vez: en `titulares` (quien empieza a ser residente activo con celular: alta, completar, convertir, importar) y
 *   en `cuentas_residente` (cuenta nueva o que cambió de número). El de `titulares` además quita la liga de quien deja de serlo. Un cambio de
 *   un celular real a otro no mueve la liga: eso lo decide `residente_cambiar_celular`.
 * - La liga solo vale mientras el celular del titular sea el de la cuenta: cambiarlo por fuera de esa función la quita. Una cuenta sin ningún
 *   residente ligado nunca se liga a quien reciba su número: se elimina.
 * - `residente_cuenta_titular(titular)`: la cuenta a la que está ligado, para la caja y la importación.
 * - `residente_titulares` (`CREATE OR REPLACE`): con cuenta, sus ligados; sin cuenta, los que tienen ese celular.
 * - `residente_cambiar_celular(titular, anterior, nuevo, conservar)`: quien llama ya guardó al titular en la misma transacción y tiene el candado
 *   `cuenta:` de los dos números. `nuevo` nulo: el titular deja de ser residente activo. `conservar` falso: el número anterior estaba mal.
 *   Primero se elimina una cuenta de `nuevo` sin ningún otro residente activo ligado (su contraseña es de alguien desconocido).
 *   Si `nuevo` ya es de otro residente activo sin cuenta, la contraseña no se lleva. Resultado:
 *   `ya_tenia` (`nuevo` ya tenía cuenta: vale su contraseña), `sin_cuenta`, `retirada`, `separada` (otros siguen ligados a la de `anterior`: cuenta
 *   nueva con la misma contraseña) o `movida`. La de `anterior` se elimina solo sin otros ligados, aunque la privada de estos esté inactiva.
 * - `residente_crear_sesion` (`CREATE OR REPLACE`): toma el candado `cuenta:`, vuelve a leer la cuenta (entrar a la vez que se cambia o elimina
 *   dejaba viva una sesión del número anterior o fallaba con 23503) y liga a quien se dio de alta a la vez que se creaba la cuenta.
 *
 * `down` quita todo lo anterior y restituye las dos funciones reemplazadas; las ligas se vuelven a deducir del celular.
 */
const T = 'cuentas_titulares';
const conflicto = '#variable_conflict use_column';
const FIRMAS = ['residente_cambiar_celular(uuid, text, text, boolean)', 'residente_cuenta_titular(uuid)'];
const DE_DISPARADOR = ['residente_ligar_titular()', 'residente_ligar_cuenta()'];

const esResidente = (x: string) => `${x}.tipo = 'residente' AND ${x}.estado = 'activo' AND COALESCE(${x}.celular, '0000000000') <> '0000000000'`;
const COLUMNAS = '(titular_id, cuenta_id, empresa_id, privada_id)';

/** Algún residente activo (distinto de `menos`) sigue ligado a la cuenta, aunque su privada esté inactiva. */
const otrosLigados = (cuenta: string, menos = 'NULL::uuid') => `EXISTS (SELECT 1 FROM ${T} l JOIN titulares t ON t.id = l.titular_id
        WHERE l.cuenta_id = ${cuenta} AND l.titular_id IS DISTINCT FROM ${menos} AND ${esResidente('t')})`;

// Sin candado `cuenta:`: aquí el titular ya está bloqueado y se invertiría el orden. Se bloquea la fila de la cuenta: quien la elimina o renumera
// hace esperar, y después ya no se encuentra.
const LIGAR_TITULAR = `CREATE FUNCTION residente_ligar_titular() RETURNS trigger ${definer} AS $$
    DECLARE cuenta uuid;
    BEGIN
      IF NOT (${esResidente('NEW')}) THEN
        DELETE FROM ${T} l WHERE l.titular_id = NEW.id;
        RETURN NULL;
      END IF;
      -- La liga vale mientras el celular del titular sea el de la cuenta.
      DELETE FROM ${T} l USING cuentas_residente a WHERE l.titular_id = NEW.id AND a.id = l.cuenta_id AND a.celular <> NEW.celular;
      IF TG_OP = 'UPDATE' THEN
        IF ${esResidente('OLD')} THEN RETURN NULL; END IF;
      END IF;
      SELECT a.id INTO cuenta FROM cuentas_residente a WHERE a.celular = NEW.celular;
      IF cuenta IS NULL THEN RETURN NULL; END IF;
      IF NOT ${otrosLigados('cuenta', 'NEW.id')} THEN
        -- Una cuenta que no es de nadie es de alguien desconocido: se elimina (como residente_eliminar_cuenta) y la persona crea la suya.
        PERFORM 1 FROM cuentas_residente a WHERE a.id = cuenta AND a.celular = NEW.celular FOR UPDATE;
        IF NOT FOUND THEN RETURN NULL; END IF;
        IF NOT ${otrosLigados('cuenta', 'NEW.id')} THEN
          DELETE FROM cuentas_residente a WHERE a.id = cuenta;
          DELETE FROM codigos_residente k WHERE k.celular = NEW.celular;
          DELETE FROM limites_residente l WHERE l.llave IN ('entrar:' || NEW.celular, 'crear:' || NEW.celular);
          INSERT INTO avisos_privacidad_bajas (cuenta_id) VALUES (cuenta) ON CONFLICT DO NOTHING;
          RETURN NULL;
        END IF;
      END IF;
      PERFORM 1 FROM cuentas_residente a WHERE a.id = cuenta AND a.celular = NEW.celular FOR KEY SHARE;
      IF FOUND THEN
        INSERT INTO ${T} ${COLUMNAS} VALUES (NEW.id, cuenta, NEW.empresa_id, NEW.privada_id) ON CONFLICT (titular_id) DO NOTHING;
      END IF;
      RETURN NULL;
    END $$`;

/** Los residentes activos con el celular de la cuenta `id`. */
const ligarPorCelular = (id: string, celular: string, si = 'true') => `INSERT INTO ${T} ${COLUMNAS}
        SELECT t.id, ${id}, t.empresa_id, t.privada_id FROM titulares t WHERE t.celular = ${celular} AND ${esResidente('t')} AND ${si}
        ON CONFLICT (titular_id) DO NOTHING;`;

const LIGAR_CUENTA = `CREATE FUNCTION residente_ligar_cuenta() RETURNS trigger ${definer} AS $$
    BEGIN
      ${ligarPorCelular('NEW.id', 'NEW.celular')}
      RETURN NULL;
    END $$`;

const titulares = (donde: string) => `RETURN QUERY
        SELECT t.id, t.empresa_id, t.privada_id, p.nombre, u.clave, t.nombre
        FROM titulares t
        JOIN privadas p ON p.id = t.privada_id AND p.estado = 'activa'
        LEFT JOIN unidades u ON u.id = t.unidad_id
        WHERE ${donde} AND t.tipo = 'residente' AND t.estado = 'activo'
        ORDER BY p.nombre, u.clave, t.nombre, t.id;`;

const TITULARES = `CREATE OR REPLACE FUNCTION residente_titulares(p_celular text)
    RETURNS TABLE (titular_id uuid, empresa_id uuid, privada_id uuid, privada_nombre text, unidad_clave text, nombre text) ${definer} AS $$
    ${conflicto}
    DECLARE cuenta uuid;
    BEGIN
      SELECT a.id INTO cuenta FROM cuentas_residente a WHERE a.celular = p_celular;
      IF cuenta IS NULL THEN
        ${titulares("t.celular = p_celular AND p_celular <> '0000000000'")}
      ELSE
        ${titulares(`t.id IN (SELECT l.titular_id FROM ${T} l WHERE l.cuenta_id = cuenta)`)}
      END IF;
    END $$`;

const crearSesion = (antes: string) => `CREATE OR REPLACE FUNCTION residente_crear_sesion(p_cuenta uuid, p_token_sha text, p_canal text, p_vida interval) RETURNS void ${definer} AS $$
    DECLARE c text; ids uuid[];
    BEGIN
      SELECT a.celular INTO c FROM cuentas_residente a WHERE a.id = p_cuenta;${antes}
      SELECT array_agg(t.titular_id) INTO ids FROM residente_titulares(c) t;
      INSERT INTO sesiones_residente (cuenta_id, token_sha256, titular_activo_id, canal, expira_en)
        VALUES (p_cuenta, p_token_sha, CASE WHEN cardinality(ids) = 1 THEN ids[1] END, p_canal, now() + p_vida);
    END $$`;

// Ligar aquí solo alcanza a una cuenta que ya es de alguien: una suelta no se abre a quien tenga hoy su número.
const ANTES_DE_LA_SESION = `
      PERFORM pg_advisory_xact_lock(hashtext('cuenta:' || c));
      PERFORM 1 FROM cuentas_residente a WHERE a.id = p_cuenta AND a.celular = c FOR KEY SHARE;
      IF NOT FOUND THEN RETURN; END IF;
      ${ligarPorCelular('p_cuenta', 'c', otrosLigados('p_cuenta'))}`;

const CAMBIAR = `CREATE FUNCTION residente_cambiar_celular(p_titular uuid, p_anterior text, p_nuevo text, p_conservar boolean)
    RETURNS TABLE (resultado text, cuenta_id uuid, cuenta_anterior_id uuid, sesiones integer) ${definer} AS $$
    ${conflicto}
    DECLARE a text := NULLIF(btrim(p_anterior), '0000000000'); b text := NULLIF(btrim(p_nuevo), '0000000000');
      de_a uuid; de_b uuid; nueva uuid; otros boolean; conservar boolean; n integer := 0;
    BEGIN
      IF a IS NOT DISTINCT FROM b THEN RETURN QUERY SELECT 'sin_cuenta', NULL::uuid, NULL::uuid, 0; RETURN; END IF;
      -- Se quita la liga del titular; abajo se vuelve a poner donde le toca.
      DELETE FROM ${T} l WHERE l.titular_id = p_titular;
      -- FOR UPDATE antes de mirar quién más está ligado: un alta a la vez (FOR KEY SHARE) termina primero y se cuenta, o espera y ya no liga.
      SELECT x.id INTO de_a FROM cuentas_residente x WHERE x.celular = a FOR UPDATE;
      otros := ${otrosLigados('de_a')};
      SELECT x.id INTO de_b FROM cuentas_residente x WHERE x.celular = b FOR UPDATE;
      IF de_b IS NOT NULL AND NOT ${otrosLigados('de_b')} THEN
        SELECT count(*)::integer INTO n FROM sesiones_residente s WHERE s.cuenta_id = de_b;
        PERFORM residente_eliminar_cuenta(de_b);
        de_b := NULL;
      END IF;
      -- Si el número nuevo ya es de otro residente sin cuenta, la contraseña no se lleva: le abriría sus datos.
      conservar := p_conservar AND NOT (de_b IS NULL AND EXISTS (SELECT 1 FROM titulares t WHERE t.celular = b AND t.id <> p_titular AND ${esResidente('t')}));
      IF de_a IS NOT NULL AND NOT otros AND (de_b IS NOT NULL OR b IS NULL OR NOT conservar) THEN
        SELECT n + count(*)::integer INTO n FROM sesiones_residente s WHERE s.cuenta_id = de_a;
        PERFORM residente_eliminar_cuenta(de_a);
      END IF;
      IF de_b IS NOT NULL THEN
        INSERT INTO ${T} ${COLUMNAS} SELECT t.id, de_b, t.empresa_id, t.privada_id FROM titulares t WHERE t.id = p_titular AND t.celular = b AND ${esResidente('t')};
        RETURN QUERY SELECT 'ya_tenia', de_b, de_a, n; RETURN;
      END IF;
      IF de_a IS NULL THEN RETURN QUERY SELECT 'sin_cuenta', NULL::uuid, NULL::uuid, n; RETURN; END IF;
      IF b IS NULL OR NOT conservar THEN RETURN QUERY SELECT 'retirada', NULL::uuid, de_a, n; RETURN; END IF;
      -- La cuenta nueva o renumerada liga sola al titular (residente_ligar_cuenta).
      IF otros THEN
        INSERT INTO cuentas_residente (celular, hash, contrasena_en) SELECT b, x.hash, x.contrasena_en FROM cuentas_residente x WHERE x.id = de_a RETURNING id INTO nueva;
        RETURN QUERY SELECT 'separada', nueva, de_a, n; RETURN;
      END IF;
      UPDATE cuentas_residente x SET celular = b WHERE x.id = de_a;
      SELECT n + count(*)::integer INTO n FROM sesiones_residente s WHERE s.cuenta_id = de_a;
      DELETE FROM sesiones_residente s WHERE s.cuenta_id = de_a;
      DELETE FROM codigos_residente k WHERE k.celular = a;
      DELETE FROM limites_residente l WHERE l.llave IN ('entrar:' || a, 'crear:' || a);
      RETURN QUERY SELECT 'movida', de_a, de_a, n;
    END $$`;

const CUENTA_TITULAR = `CREATE FUNCTION residente_cuenta_titular(p_titular uuid) RETURNS TABLE (celular text, creada_en timestamptz) ${definer} AS $$
    BEGIN
      RETURN QUERY SELECT a.celular, a.creada_en FROM ${T} l JOIN cuentas_residente a ON a.id = l.cuenta_id WHERE l.titular_id = p_titular;
    END $$`;

/** La de `sql-residente` con celular (la vigente antes de esta migración), para `down`. */
const TITULARES_ANTERIOR = funciones('celular')[0].replace('CREATE FUNCTION', 'CREATE OR REPLACE FUNCTION');

export class CambiarCelular1797281400000 implements MigrationInterface {
  name = 'CambiarCelular1797281400000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE TABLE ${T} (
      titular_id uuid NOT NULL, cuenta_id uuid NOT NULL, empresa_id uuid NOT NULL, privada_id uuid NOT NULL, ligado_en timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT ${T}_pk PRIMARY KEY (titular_id),
      CONSTRAINT ${T}_cuenta_fk FOREIGN KEY (cuenta_id) REFERENCES cuentas_residente (id) ON DELETE CASCADE,
      CONSTRAINT ${T}_titular_fk FOREIGN KEY (privada_id, titular_id) REFERENCES titulares (privada_id, id),
      CONSTRAINT ${T}_privada_fk FOREIGN KEY (empresa_id, privada_id) REFERENCES privadas (empresa_id, id))`);
    await q.query(`CREATE INDEX ${T}_cuenta_ix ON ${T} (cuenta_id)`);
    await q.query(`ALTER TABLE ${T} ENABLE ROW LEVEL SECURITY`);
    await q.query(`ALTER TABLE ${T} FORCE ROW LEVEL SECURITY`);
    await q.query(`CREATE POLICY acceso ON ${T} TO keyloop_acceso USING (true) WITH CHECK (true)`);
    // La app no tiene permisos sobre la tabla; las restrictivas son la regla de toda tabla (un residente no pasa por RLS aunque alguien los diera).
    const nada = 'NOT app_es_residente()';
    await q.query(`CREATE POLICY residente_select ON ${T} AS RESTRICTIVE FOR SELECT TO keyloop_app USING (${nada})`);
    await q.query(`CREATE POLICY residente_insert ON ${T} AS RESTRICTIVE FOR INSERT TO keyloop_app WITH CHECK (${nada})`);
    await q.query(`CREATE POLICY residente_update ON ${T} AS RESTRICTIVE FOR UPDATE TO keyloop_app USING (${nada}) WITH CHECK (${nada})`);
    await q.query(`CREATE POLICY residente_delete ON ${T} AS RESTRICTIVE FOR DELETE TO keyloop_app USING (${nada})`);
    await q.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ${T} TO keyloop_acceso`);

    await comoAcceso(q, async () => {
      // El relleno va como `keyloop_acceso`: con FORCE, el dueño no ve titulares.
      await q.query(`INSERT INTO ${T} ${COLUMNAS} SELECT t.id, a.id, t.empresa_id, t.privada_id FROM titulares t JOIN cuentas_residente a ON a.celular = t.celular WHERE ${esResidente('t')}`);
      for (const sql of [LIGAR_TITULAR, LIGAR_CUENTA, TITULARES, CAMBIAR, CUENTA_TITULAR, crearSesion(ANTES_DE_LA_SESION)]) await q.query(sql);
    });
    // Antes de quitar el permiso de PUBLIC: crear el disparador lo pide.
    await q.query('CREATE TRIGGER ligar_cuenta AFTER INSERT OR UPDATE OF celular, tipo, estado ON titulares FOR EACH ROW EXECUTE FUNCTION residente_ligar_titular()');
    await q.query('CREATE TRIGGER ligar_titulares AFTER INSERT OR UPDATE OF celular ON cuentas_residente FOR EACH ROW EXECUTE FUNCTION residente_ligar_cuenta()');
    await permisos(q, DE_DISPARADOR, FIRMAS);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query('DROP TRIGGER ligar_cuenta ON titulares');
    await q.query('DROP TRIGGER ligar_titulares ON cuentas_residente');
    await comoAcceso(q, async () => {
      for (const f of [...FIRMAS, ...DE_DISPARADOR]) await q.query(`DROP FUNCTION ${f}`);
      await q.query(TITULARES_ANTERIOR);
      await q.query(crearSesion(''));
    });
    await q.query(`DROP TABLE ${T}`);
  }
}
