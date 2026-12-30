import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import type { QueryRunner } from 'typeorm';
import { FirmasEnAlta1797280700000 } from '../src/db/migraciones/1797280700000-firmas-en-alta';
import { crearDs, escenarioHttp, probar } from './arnes';

/**
 * Spec 050 (F2, AC-8): lo único que puede cambiar en la evidencia de una firma es `titular_id`, de nulo a un id, y solo se borra lo que nadie ligó. Se
 * prueba con el rol dueño y con el superusuario, a los que solo los detiene el trigger, y con el de la app. Datos inventados.
 */
describe('migración firmas en el alta (spec 050, F2)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let owner: Client;
  let db: Client;
  let ds: ReturnType<typeof crearDs>;
  let n = 0;
  const TABLAS = ['firmas_impresiones', 'firmas_titular'];
  const qr = () => ({ query: (sql: string, params?: unknown[]) => owner.query(sql, params) }) as unknown as QueryRunner;
  const migracion = new FirmasEnAlta1797280700000();
  /** Como `migrar.js`: cada migración en su transacción. */
  const correr = async (sentido: 'up' | 'down') => {
    await owner.query('BEGIN');
    try {
      await migracion[sentido](qr());
      await owner.query('COMMIT');
    } catch (x) {
      await owner.query('ROLLBACK');
      throw x;
    }
  };
  const esquema = async () => ({
    columnas: (await db.query("SELECT table_name || '.' || column_name || ' ' || is_nullable AS x FROM information_schema.columns WHERE table_name IN ('firmas_titular', 'firmas_impresiones', 'enlaces_firma') AND column_name IN ('titular_id', 'alta_id') ORDER BY 1")).rows.map((r) => r.x),
    restricciones: (await db.query("SELECT conrelid::regclass::text || ' ' || conname || ' ' || pg_get_constraintdef(oid) AS x FROM pg_constraint WHERE conrelid::regclass::text IN ('firmas_titular', 'firmas_impresiones', 'enlaces_firma', 'documentos_titular') ORDER BY 1")).rows.map((r) => r.x),
    indices: (await db.query("SELECT indexdef AS x FROM pg_indexes WHERE tablename IN ('firmas_titular', 'firmas_impresiones', 'enlaces_firma', 'documentos_titular') ORDER BY 1")).rows.map((r) => r.x),
    politicas: (await db.query("SELECT tablename || ' ' || policyname || ' ' || cmd || ' ' || COALESCE(qual, '') AS x FROM pg_policies WHERE tablename IN ('firmas_titular', 'firmas_impresiones') ORDER BY 1")).rows.map((r) => r.x),
    funciones: (await db.query("SELECT proname, pg_get_userbyid(proowner) AS de, prosecdef AS definer, proconfig, pg_get_function_result(oid) AS da, has_function_privilege('public', oid, 'EXECUTE') AS todos, has_function_privilege('keyloop_app', oid, 'EXECUTE') AS app, md5(prosrc) AS cuerpo FROM pg_proc WHERE proname IN ('firmas_inmutables', 'enlace_firma_resolver', 'altas_en_espera_borrar_firmas') ORDER BY 1")).rows,
    permisos: (await db.query("SELECT table_name || '.' || column_name || ' ' || grantee || ' ' || privilege_type AS x FROM information_schema.column_privileges WHERE table_name IN ('firmas_titular', 'firmas_impresiones', 'enlaces_firma', 'altas_en_espera') AND grantee IN ('keyloop_app', 'keyloop_acceso') ORDER BY 1")).rows.map((r) => r.x),
  });

  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo']);
    owner = new Client({ connectionString: e.base.urlOwner });
    db = new Client({ connectionString: e.base.urlAdmin });
    ds = crearDs(e.base.urlApp, 1);
    await Promise.all([owner.connect(), db.connect(), ds.initialize()]);
  });
  afterAll(async () => {
    await ds.destroy();
    await owner.end();
    await db.end();
    await e.cerrar();
  });

  type Privada = 'norte' | 'sur';
  const [q1, q2]: Privada[] = ['norte', 'sur'];
  const ancla = async (privada: Privada = q1, expira = '24 hours'): Promise<string> => {
    const id = randomUUID();
    await db.query("INSERT INTO altas_en_espera (id, empresa_id, privada_id, creado_por, tipo, nombre, creado_en, expira_en) SELECT $1, empresa_id, id, $3, 'proveedor', 'Persona Ficticia', now() - interval '3 days', now() + $4::interval FROM privadas WHERE id = $2", [id, e.ids.privadas[privada], e.ids.usuarios['caja.norte'], expira]);
    return id;
  };
  /** Una firma en papel con su hoja impresa y su documento, de una ancla (o de un titular). */
  const firma = async (altaId: string | null, titularId: string | null = null, privada: Privada = q1): Promise<{ id: string; impresion: string }> => {
    const quien = [e.ids.privadas[privada], e.ids.usuarios['caja.norte'], titularId, altaId];
    const comunes = `'reglamento', 'proveedor', 'v${++n}', 'h', 'h', '{}'`;
    const [{ id: documento }] = (await db.query("INSERT INTO documentos_titular (empresa_id, privada_id, creado_por, titular_id, alta_id, clase, estado, clave, huella, origen, bytes, activo_en) SELECT empresa_id, id, $2, $3::uuid, $4::uuid, 'reglamento', CASE WHEN $3::uuid IS NULL THEN 'en_espera' ELSE 'activo' END, 'k-' || $5::int, 'h', 'firma', 10, now() FROM privadas WHERE id = $1 RETURNING id", [...quien, n])).rows;
    const [{ id: impresion }] = (await db.query(`INSERT INTO firmas_impresiones (empresa_id, privada_id, creado_por, titular_id, alta_id, clase, tipo_persona, version, huella_original, huella_texto, datos_privada, impreso) SELECT empresa_id, id, $2, $3, $4, ${comunes}, '{}' FROM privadas WHERE id = $1 RETURNING id`, quien)).rows;
    const [{ id }] = (await db.query(
      `INSERT INTO firmas_titular (empresa_id, privada_id, creado_por, titular_id, alta_id, clase, tipo_persona, version, huella_original, huella_texto, datos_privada, documento_id, medio, atendio_por, firmado_en, huella_firmado, impreso, impresion_id)
       SELECT empresa_id, id, $2::uuid, $3, $4, ${comunes}, $5, 'papel', $2::uuid, now(), 'h', '{"nombre": "Persona Ficticia", "n": 1}', $6 FROM privadas WHERE id = $1 RETURNING id`, [...quien, documento, impresion])).rows;
    return { id, impresion };
  };
  const fallo = (c: Client, sql: string, params: unknown[] = []) => c.query(sql, params).then((r) => `pasó ${r.rowCount}`, (x: { code: string }) => x.code);
  const fila = async (t: string, id: string) => (await db.query(`SELECT x::text AS x FROM ${t} x WHERE id = $1`, [id])).rows[0]?.x as string | undefined;

  it('up y down repetibles', async () => {
    const antes = await esquema();
    expect(antes.columnas).toHaveLength(6);
    expect(antes.funciones).toMatchObject([
      { proname: 'altas_en_espera_borrar_firmas', de: 'keyloop_acceso', definer: true, todos: false, app: true }, { proname: 'enlace_firma_resolver', de: 'keyloop_acceso', definer: true, todos: false, app: true }, { proname: 'firmas_inmutables', proconfig: ['search_path=pg_catalog, pg_temp'] },
    ]);
    await correr('up');
    expect(await esquema()).toEqual(antes);
    await correr('down');
    const abajo = await esquema();
    expect([abajo.columnas, abajo.funciones.map((f) => f.proname)]).toEqual([['enlaces_firma.titular_id NO', 'firmas_impresiones.titular_id NO', 'firmas_titular.titular_id NO'], ['enlace_firma_resolver', 'firmas_inmutables']]);
    expect(abajo.permisos.filter((p) => /^firmas_.*(UPDATE|keyloop_acceso)/.test(p))).toEqual([]);
    await correr('down');
    expect(await esquema()).toEqual(abajo);
    await correr('up');
    expect(await esquema()).toEqual(antes);
  });

  it('AC-8: ninguna otra columna cambia, ni sola ni junto con el ligado; ni siquiera con el rol dueño o el superusuario', async () => {
    const altaId = await ancla();
    const { id, impresion } = await firma(altaId);
    const titular = e.ids.titulares.jardines;
    for (const t of TABLAS) await owner.query(`ALTER TABLE ${t} NO FORCE ROW LEVEL SECURITY`); // con RLS forzada el dueño no vería filas: que lo impida el trigger
    try {
      for (const [t, esta] of [['firmas_titular', id], ['firmas_impresiones', impresion]]) {
        const columnas: { c: string; tipo: string }[] = (await db.query("SELECT column_name AS c, data_type AS tipo FROM information_schema.columns WHERE table_name = $1 AND column_name <> 'titular_id' ORDER BY 1", [t])).rows;
        expect(columnas.length).toBeGreaterThan(14);
        const antes = await fila(t, esta);
        const otro: Record<string, string> = { uuid: 'gen_random_uuid()', text: "'otro'", jsonb: `'{"otro": true}'`, 'timestamp with time zone': "now() + interval '1 microsecond'" };
        for (const { c, tipo } of columnas) {
          expect(otro[tipo]).toBeDefined();
          for (const cliente of [owner, db]) {
            expect([t, c, await fallo(cliente, `UPDATE ${t} SET ${c} = ${otro[tipo]} WHERE id = $1`, [esta])]).toEqual([t, c, '42501']);
            expect([t, c, 'al ligar', await fallo(cliente, `UPDATE ${t} SET titular_id = $2, ${c} = ${otro[tipo]} WHERE id = $1`, [esta, titular])]).toEqual([t, c, 'al ligar', '42501']);
          }
        }
        // Un nulo que se llena, un valor que se vacía y uno «igual» para jsonb pero escrito distinto tampoco.
        const raros = t === 'firmas_titular' ? ["trazo = '{}'", "ip = '203.0.113.1'", `impreso = '{"nombre": "Persona Ficticia", "n": 1.0}'`] : ["actualizado_por = creado_por"];
        for (const cambio of raros) expect([cambio, await fallo(db, `UPDATE ${t} SET titular_id = $2, ${cambio} WHERE id = $1`, [esta, titular])]).toEqual([cambio, '42501']);
        for (const sql of [`UPDATE ${t} SET titular_id = NULL WHERE id = $1`, `UPDATE ${t} SET medio = medio WHERE id = $1`.replace(/medio/g, 'version')]) expect([sql, await fallo(db, sql, [esta])]).toEqual([sql, '42501']);
        expect(await fila(t, esta)).toBe(antes);
        expect(await fallo(owner, `TRUNCATE ${t} CASCADE`)).toBe('42501');
      }
    } finally {
      for (const t of TABLAS) await owner.query(`ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`);
    }
  });

  it('AC-8: se liga una sola vez, con el resto idéntico; ligada ya no cambia de titular, no se suelta y no se borra', async () => {
    const { id, impresion } = await firma(await ancla());
    const titular = e.ids.titulares.jardines;
    for (const [t, esta] of [['firmas_impresiones', impresion], ['firmas_titular', id]]) {
      const resto = async () => (await db.query(`SELECT (to_jsonb(x) - 'titular_id')::text AS r, titular_id FROM ${t} x WHERE id = $1`, [esta])).rows[0];
      const antes = await resto();
      expect(await fallo(db, `UPDATE ${t} SET titular_id = $2 WHERE id = $1`, [esta, titular])).toBe('pasó 1');
      expect(await resto()).toEqual({ r: antes.r, titular_id: titular });
      for (const [sql, p] of [[`UPDATE ${t} SET titular_id = $2 WHERE id = $1`, [esta, e.ids.titulares.ana]], [`UPDATE ${t} SET titular_id = $2 WHERE id = $1`, [esta, titular]], [`UPDATE ${t} SET titular_id = NULL WHERE id = $1`, [esta]], [`DELETE FROM ${t} WHERE id = $1`, [esta]]] as const) expect([sql, await fallo(db, sql, [...p])]).toEqual([sql, '42501']);
    }
    // Lo de siempre, firmado en la ficha: tampoco se borra (B-3). Y nadie firma sin ser de un titular o de un alta.
    const deFicha = await firma(null, titular);
    expect(await fallo(db, 'DELETE FROM firmas_titular WHERE id = $1', [deFicha.id])).toBe('42501');
    await expect(firma(null)).rejects.toMatchObject({ code: '23514' });
  });

  it('la app solo escribe titular_id y no borra; la función de purga solo borra lo no ligado de anclas vencidas de su privada', async () => {
    const [vencida, vigente, ajena] = [await ancla(q1, '-1 minutes'), await ancla(), await ancla(q2, '-1 minutes')];
    const [suelta, ligada, deVigente, deAjena] = [await firma(vencida), await firma(vencida), await firma(vigente), await firma(ajena, null, q2)];
    for (const [t, id] of [['firmas_impresiones', ligada.impresion], ['firmas_titular', ligada.id]]) await db.query(`UPDATE ${t} SET titular_id = $2 WHERE id = $1`, [id, e.ids.titulares.jardines]);
    const [{ empresa_id: empresaId }] = (await db.query('SELECT empresa_id FROM privadas WHERE id = $1', [e.ids.privadas.norte])).rows;
    const ctx = { empresaId, privadas: [e.ids.privadas.norte], privadaId: e.ids.privadas.norte, rol: 'cajero' as const };
    for (const sql of ['DELETE FROM firmas_titular', 'DELETE FROM firmas_impresiones', "UPDATE firmas_titular SET impreso = '{}'", 'UPDATE firmas_titular SET alta_id = NULL', "UPDATE firmas_impresiones SET version = 'x'"]) {
      expect([sql, await probar(ds, ctx, (m) => m.query(sql)).then(() => 'pasó', (x: { code: string }) => x.code)]).toEqual([sql, '42501']);
    }
    const quedan = async () => (await db.query('SELECT id FROM firmas_titular WHERE id = ANY($1)', [[suelta.id, ligada.id, deVigente.id, deAjena.id]])).rows.map((r) => r.id).sort();
    const purgar = async (privada: Privada, rol: string) => {
      await db.query('BEGIN');
      await db.query("SELECT set_config('app.empresa_id', $1, true), set_config('app.privadas', $2, true), set_config('app.rol', $3, true)", [empresaId, `{${e.ids.privadas.norte}}`, rol]);
      await db.query('SET LOCAL ROLE keyloop_app');
      const r = (await db.query('SELECT altas_en_espera_borrar_firmas($1, $2) AS n', [e.ids.privadas[privada], [vencida, vigente, ajena]])).rows[0].n;
      await db.query('COMMIT');
      return r as number;
    };
    const todas = await quedan();
    expect([todas.length, await purgar(q2, 'sistema'), await purgar(q1, 'residente'), await quedan()]).toEqual([4, 0, 0, todas]);
    expect(await purgar(q1, 'sistema')).toBe(1);
    expect(await quedan()).toEqual([ligada.id, deVigente.id, deAjena.id].sort());
    expect((await db.query('SELECT id FROM firmas_impresiones WHERE id = ANY($1)', [[suelta.impresion, ligada.impresion, deVigente.impresion, deAjena.impresion]])).rowCount).toBe(3);
  });

  it('un código vivo por alta; down se niega con 55000 si algo se firmó en un alta, sin cambiar nada', async () => {
    const altaId = await ancla();
    const codigo = (letra: string) => fallo(db, "INSERT INTO enlaces_firma (empresa_id, privada_id, creado_por, alta_id, token_sha256, expira_en) SELECT empresa_id, privada_id, creado_por, id, repeat($2, 64), now() + interval '30 minutes' FROM altas_en_espera WHERE id = $1", [altaId, letra]);
    expect([await codigo('a'), await codigo('b')]).toEqual(['pasó 1', '23505']);
    const antes = await esquema();
    await expect(correr('down')).rejects.toMatchObject({ code: '55000' });
    expect(await esquema()).toEqual(antes);
  });
});
