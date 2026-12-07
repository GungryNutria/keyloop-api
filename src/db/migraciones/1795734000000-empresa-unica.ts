import { MigrationInterface, QueryRunner } from 'typeorm';
import { Operador1795733400000 } from './1795733400000-operador';

/**
 * Empresa única (spec 003, REQ-1 a REQ-6; ADR 0004). Retira el rol `operador` y todo lo que existía para él, y
 * conserva `empresa_id` y su RLS como capa técnica con una sola fila en `empresas` ("InnovAccess").
 *
 * - Más de una empresa: se detiene sin cambiar nada (corre en la transacción de migraciones).
 * - 0 empresas (base nueva): solo cambia el esquema; si hay operadores y ninguna empresa, se detiene sin cambiar nada.
 * - Los UPDATE/DELETE de datos se hacen con RLS sin FORCE, porque el dueño no tiene política y con FORCE no vería filas.
 */
const TABLAS_RLS = ['empresas', 'usuarios', 'sesiones', 'bitacora'];
const COPIABLES = ['tarifas', 'ciclos_escolares', 'descuentos', 'series_folio'];

export class EmpresaUnica1795734000000 implements MigrationInterface {
  name = 'EmpresaUnica1795734000000';

  public async up(q: QueryRunner): Promise<void> {
    // Sin FORCE el dueño ve todas las filas; con FORCE y sin política no vería ninguna (ni las empresas que hay que contar).
    for (const t of TABLAS_RLS) await q.query(`ALTER TABLE ${t} NO FORCE ROW LEVEL SECURITY`);
    const [{ n }] = (await q.query('SELECT count(*)::int AS n FROM empresas')) as { n: number }[];
    if (n > 1) {
      throw new Error(`Hay ${n} empresas; la 003 solo admite una (InnovAccess). No se cambió nada.`);
    }
    if (n === 0) {
      const [{ operadores }] = (await q.query("SELECT count(*)::int AS operadores FROM usuarios WHERE rol = 'operador'")) as { operadores: number }[];
      if (operadores > 0) throw new Error('Hay operadores sin empresa; no se cambió nada.');
    }

    let convertidos = 0;
    let sesionesCerradas = 0;
    let quien: string | null = null;
    if (n === 1) {
      await q.query("UPDATE empresas SET nombre = 'InnovAccess'");
      const operadores = (await q.query("SELECT id FROM usuarios WHERE rol = 'operador' ORDER BY creado_en")) as { id: string }[];
      convertidos = operadores.length;
      sesionesCerradas = ((await q.query('SELECT count(*)::int AS n FROM sesiones WHERE empresa_id IS NULL')) as { n: number }[])[0].n;
      await q.query("UPDATE usuarios SET rol = 'administrador', empresa_id = (SELECT id FROM empresas) WHERE rol = 'operador'");
      await q.query('DELETE FROM sesiones WHERE empresa_id IS NULL');
      // La bitácora pide un usuario: el operador convertido o, si no había, el primer administrador.
      quien = operadores[0]?.id ?? (((await q.query("SELECT id FROM usuarios WHERE rol = 'administrador' ORDER BY creado_en LIMIT 1")) as { id: string }[])[0]?.id ?? null);
    }

    // Restricciones: sin 'operador' y sin la regla "operador <=> sin empresa"; la empresa pasa a ser obligatoria.
    await q.query('ALTER TABLE usuarios DROP CONSTRAINT usuarios_rol_empresa_ck');
    await q.query('ALTER TABLE usuarios DROP CONSTRAINT usuarios_rol_ck');
    await q.query("ALTER TABLE usuarios ADD CONSTRAINT usuarios_rol_ck CHECK (rol IN ('administrador', 'supervisor', 'cajero'))");
    await q.query('ALTER TABLE usuarios ALTER COLUMN empresa_id SET NOT NULL');
    await q.query('ALTER TABLE sesiones ALTER COLUMN empresa_id SET NOT NULL');

    // Políticas, funciones y grants del operador.
    for (const t of [...COPIABLES, 'empresas', 'usuarios']) {
      await q.query(`DROP POLICY operador_lee ON ${t}`);
      await q.query(`DROP POLICY operador_crea ON ${t}`);
    }
    await q.query('DROP POLICY operador_lee ON privadas');
    await q.query('DROP POLICY operador_crea ON privadas');
    await q.query('DROP POLICY operador_edita ON privadas');
    await q.query('DROP POLICY operador_lee ON bitacora');
    await q.query('DROP POLICY operador_crea ON bitacora');
    await q.query('DROP POLICY operador_lee_plataforma ON bitacora');
    await q.query('DROP FUNCTION acceso_crear_operador(text, text, text)');
    await q.query('DROP FUNCTION app_es_operador()');
    // De lo que agregó la migración del operador, `keyloop_acceso` conserva INSERT en bitacora, USAGE en bitacora_id_seq y
    // la política `acceso_operador` (INSERT en bitacora, a pesar del nombre): `acceso_cambiar_contrasena` (1795733500000)
    // deja bitácora con ese rol. Solo se quita lo que usaba `acceso_crear_operador`: INSERT en usuarios.
    await q.query('REVOKE INSERT ON usuarios FROM keyloop_acceso');

    if (quien) {
      await q.query(
        "INSERT INTO bitacora (empresa_id, privada_id, usuario_id, entidad, entidad_id, accion, despues) SELECT id, NULL, $1, 'empresa', id::text, 'migracion_empresa_unica', $2::jsonb FROM empresas",
        [quien, JSON.stringify({ administradoresConvertidos: convertidos, sesionesCerradas })],
      );
    }
    for (const t of TABLAS_RLS) await q.query(`ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`);
  }

  /** Recrea lo borrado para poder regresar en dev. No devuelve el rol de la cuenta convertida ni el nombre anterior. */
  public async down(q: QueryRunner): Promise<void> {
    await q.query('ALTER TABLE sesiones ALTER COLUMN empresa_id DROP NOT NULL');
    await q.query('ALTER TABLE usuarios ALTER COLUMN empresa_id DROP NOT NULL');
    await q.query('ALTER TABLE usuarios DROP CONSTRAINT usuarios_rol_ck');
    await q.query("ALTER TABLE usuarios ADD CONSTRAINT usuarios_rol_ck CHECK (rol IN ('operador', 'administrador', 'supervisor', 'cajero'))");
    await q.query("ALTER TABLE usuarios ADD CONSTRAINT usuarios_rol_empresa_ck CHECK ((rol = 'operador') = (empresa_id IS NULL))");

    await q.query("CREATE FUNCTION app_es_operador() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT COALESCE(current_setting('app.rol', true) = 'operador', false) $$");
    for (const t of COPIABLES) {
      await q.query(`CREATE POLICY operador_lee ON ${t} FOR SELECT TO keyloop_app USING (app_es_operador())`);
      await q.query(`CREATE POLICY operador_crea ON ${t} FOR INSERT TO keyloop_app WITH CHECK (app_es_operador())`);
    }
    for (const t of ['empresas', 'privadas']) {
      await q.query(`CREATE POLICY operador_lee ON ${t} FOR SELECT TO keyloop_app USING (app_es_operador())`);
      await q.query(`CREATE POLICY operador_crea ON ${t} FOR INSERT TO keyloop_app WITH CHECK (app_es_operador())`);
    }
    await q.query('CREATE POLICY operador_edita ON privadas FOR UPDATE TO keyloop_app USING (app_es_operador()) WITH CHECK (app_es_operador())');
    await q.query("CREATE POLICY operador_lee ON usuarios FOR SELECT TO keyloop_app USING (app_es_operador() AND rol IN ('operador','administrador'))");
    await q.query("CREATE POLICY operador_crea ON usuarios FOR INSERT TO keyloop_app WITH CHECK (app_es_operador() AND rol IN ('operador','administrador'))");
    await q.query("CREATE POLICY operador_crea ON bitacora FOR INSERT TO keyloop_app WITH CHECK (app_es_operador() AND entidad IN ('empresa', 'privada'))");
    await q.query("CREATE POLICY operador_lee ON bitacora FOR SELECT TO keyloop_app USING (app_es_operador() AND entidad IN ('empresa', 'privada'))");
    // INSERT en usuarios y `acceso_crear_operador` de la migración del operador. Su `up` también recrea la política
    // `acceso_operador` (que el `up` de esta migración conserva), así que se borra antes para no duplicarla.
    await q.query('DROP POLICY acceso_operador ON bitacora');
    await new Operador1795733400000().up(q);
  }
}
