import { MigrationInterface, QueryRunner } from 'typeorm';
import { comoAcceso, definer, permisos } from '../sql-residente';

/**
 * Escrita a mano: al cambiar el celular, el residente conserva su cuenta del portal (SCRUM-84). Solo funciones; ninguna tabla ni dato.
 *
 * - `residente_cambiar_celular(titular, anterior, nuevo, conservar)`: quien llama ya guardó al titular en la misma transacción y tiene el candado
 *   `cuenta:` de los dos números. `nuevo` nulo: el titular deja de ser residente activo. `conservar` falso: el número anterior estaba mal.
 *   Primero se elimina una cuenta de `nuevo` que no sea de ningún otro residente activo (su contraseña es de alguien desconocido). Resultado:
 *   `ya_tenia` (`nuevo` ya tenía cuenta: vale su contraseña), `sin_cuenta`, `retirada`, `separada` (otros siguen en `anterior`: cuenta nueva con
 *   la misma contraseña) o `movida`. La cuenta de `anterior` se elimina solo si ningún otro residente activo la usa, aunque su privada esté inactiva.
 * - `residente_crear_sesion` (misma firma, `CREATE OR REPLACE`): además toma el candado `cuenta:` y vuelve a leer la cuenta. Sin eso, entrar a la vez
 *   que se cambia o se elimina la cuenta dejaba viva una sesión del número anterior o fallaba con 23503.
 *
 * `down` borra la primera y restituye la de `1797280600000-sesion-app-vence`.
 */
const conflicto = '#variable_conflict use_column';
const FIRMA = 'residente_cambiar_celular(uuid, text, text, boolean)';

const crearSesion = (candado: string) => `CREATE OR REPLACE FUNCTION residente_crear_sesion(p_cuenta uuid, p_token_sha text, p_canal text, p_vida interval) RETURNS void ${definer} AS $$
    DECLARE c text; ids uuid[];
    BEGIN
      SELECT a.celular INTO c FROM cuentas_residente a WHERE a.id = p_cuenta;${candado}
      SELECT array_agg(t.titular_id) INTO ids FROM residente_titulares(c) t;
      INSERT INTO sesiones_residente (cuenta_id, token_sha256, titular_activo_id, canal, expira_en)
        VALUES (p_cuenta, p_token_sha, CASE WHEN cardinality(ids) = 1 THEN ids[1] END, p_canal, now() + p_vida);
    END $$`;

const CON_CANDADO = `
      PERFORM pg_advisory_xact_lock(hashtext('cuenta:' || c));
      IF NOT EXISTS (SELECT 1 FROM cuentas_residente a WHERE a.id = p_cuenta AND a.celular = c) THEN RETURN; END IF;`;

const CAMBIAR = `CREATE FUNCTION residente_cambiar_celular(p_titular uuid, p_anterior text, p_nuevo text, p_conservar boolean)
    RETURNS TABLE (resultado text, cuenta_id uuid, cuenta_anterior_id uuid, sesiones integer) ${definer} AS $$
    ${conflicto}
    DECLARE a text := NULLIF(btrim(p_anterior), '0000000000'); b text := NULLIF(btrim(p_nuevo), '0000000000');
      de_a uuid; de_b uuid; nueva uuid; otros boolean; n integer := 0;
    BEGIN
      IF a IS NOT DISTINCT FROM b THEN RETURN QUERY SELECT 'sin_cuenta', NULL::uuid, NULL::uuid, 0; RETURN; END IF;
      SELECT x.id INTO de_a FROM cuentas_residente x WHERE x.celular = a;
      otros := EXISTS (SELECT 1 FROM titulares t WHERE t.celular = a AND t.tipo = 'residente' AND t.estado = 'activo' AND t.id <> p_titular);
      SELECT x.id INTO de_b FROM cuentas_residente x WHERE x.celular = b;
      IF de_b IS NOT NULL AND NOT EXISTS (SELECT 1 FROM titulares t WHERE t.celular = b AND t.tipo = 'residente' AND t.estado = 'activo' AND t.id <> p_titular) THEN
        SELECT count(*)::integer INTO n FROM sesiones_residente s WHERE s.cuenta_id = de_b;
        PERFORM residente_eliminar_cuenta(de_b);
        de_b := NULL;
      END IF;
      IF de_a IS NOT NULL AND NOT otros AND (de_b IS NOT NULL OR b IS NULL OR NOT p_conservar) THEN
        SELECT n + count(*)::integer INTO n FROM sesiones_residente s WHERE s.cuenta_id = de_a;
        PERFORM residente_eliminar_cuenta(de_a);
      END IF;
      IF de_b IS NOT NULL THEN RETURN QUERY SELECT 'ya_tenia', de_b, de_a, n; RETURN; END IF;
      IF de_a IS NULL THEN RETURN QUERY SELECT 'sin_cuenta', NULL::uuid, NULL::uuid, n; RETURN; END IF;
      IF b IS NULL OR NOT p_conservar THEN RETURN QUERY SELECT 'retirada', NULL::uuid, de_a, n; RETURN; END IF;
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

export class CambiarCelular1797281400000 implements MigrationInterface {
  name = 'CambiarCelular1797281400000';

  public async up(q: QueryRunner): Promise<void> {
    await comoAcceso(q, async () => {
      await q.query(CAMBIAR);
      await q.query(crearSesion(CON_CANDADO));
    });
    await permisos(q, [], [FIRMA]);
  }

  public async down(q: QueryRunner): Promise<void> {
    await comoAcceso(q, async () => {
      await q.query(`DROP FUNCTION IF EXISTS ${FIRMA}`);
      await q.query(crearSesion(''));
    });
  }
}
