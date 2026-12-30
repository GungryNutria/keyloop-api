import { Client } from 'pg';
import type { QueryRunner } from 'typeorm';
import { normalizarEdificio } from '../src/core/unidad';
import { Domicilios1797282000000 } from '../src/db/migraciones/1797282000000-domicilios';
import { baseAislada, idsF1 } from './arnes';

/**
 * Spec 058 (E1): la migración de domicilios. Se siembra y se lee como superusuario; `up` y `down` corren como el dueño, sin BYPASSRLS, igual que en
 * producción. Lo que escribe la API anterior se repite aquí con su mismo SQL y el rol de la app.
 */
describe('migración domicilios (spec 058)', () => {
  let base: Awaited<ReturnType<typeof baseAislada>>;
  let db: Client;
  let owner: Client;
  let app: Client;
  const { norte } = idsF1().privadas;
  const empresa = idsF1().empresas.innovaccess;
  const migracion = new Domicilios1797282000000();
  const qr = () => ({ query: (sql: string) => owner.query(sql) }) as unknown as QueryRunner;
  const filas = async (sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows;
  const correr = async (que: 'up' | 'down') => {
    await owner.query('BEGIN');
    try {
      await migracion[que](qr());
      await owner.query('COMMIT');
    } catch (e) {
      await owner.query('ROLLBACK');
      throw e;
    }
  };
  const casas = () => filas('SELECT id, clave, calle_id, edificio, interior, busqueda, estado FROM unidades ORDER BY id');
  const ligas = async () => ({
    titulares: await filas('SELECT id, unidad_id FROM titulares ORDER BY id'),
    tags: await filas('SELECT id, unidad_id FROM tags ORDER BY id'),
    renglones: await filas('SELECT id, unidad_id FROM ticket_renglones ORDER BY id'),
  });
  const calle = async (nombre: string, clave: string): Promise<string> =>
    (await filas('INSERT INTO calles (empresa_id, privada_id, nombre, nombre_norm, clave_corta) VALUES ($1, $2, $3, lower($3), $4) RETURNING id', [empresa, norte, nombre, clave]))[0].id;
  const casa = async (calleId: string, edificio: string | null, interior: string, clave: string, estado = 'activa'): Promise<string> =>
    (await filas('INSERT INTO unidades (empresa_id, privada_id, calle_id, edificio, interior, clave, busqueda, estado) VALUES ($1, $2, $3, $4, $5, $6, lower($6), $7) RETURNING id', [empresa, norte, calleId, edificio, interior, clave, estado]))[0].id;
  /** El edificio al que quedó ligada una casa. */
  const edificioDe = async (id: string) => (await filas('SELECT e.id, e.nombre, e.nombre_norm AS norm, e.calle_id AS calle FROM unidades u JOIN edificios e ON e.id = u.edificio_id WHERE u.id = $1', [id]))[0];
  const sinLigar = async () => (await filas("SELECT count(*)::int AS n FROM unidades WHERE btrim(coalesce(edificio, '')) <> '' AND edificio_id IS NULL"))[0].n;

  beforeEach(async () => {
    base = await baseAislada();
    db = new Client({ connectionString: base.urlAdmin });
    owner = new Client({ connectionString: base.urlOwner });
    app = new Client({ connectionString: base.urlApp });
    for (const c of [db, owner, app]) await c.connect();
    await app.query("SELECT set_config('app.empresa_id', $1, false), set_config('app.privadas', $2, false), set_config('app.privada_id', $3, false), set_config('app.rol', 'cajero', false)", [empresa, `{${norte}}`, norte]);
  });
  afterEach(async () => {
    for (const c of [db, owner, app]) await c.end();
    await base.destruir();
  });

  it('AC-1: liga cada casa con su edificio y no cambia ids, claves, textos ni a quién pertenecen titulares, TAGs y tickets', async () => {
    await correr('down');
    const c = await calle('Calle Encino', 'ENC');
    const a = await casa(c, 'Torre Ébano', '1', 'ENC-EBANO-1');
    const b = await casa(c, 'ebano', '2', 'ENC-EBANO-2');
    const d = await casa(c, 'Torre Ébano', '3', 'ENC-EBANO-3');
    const sola = await casa(c, null, '9', 'ENC-9');
    const vacia = await casa(c, ' ', '10', 'ENC-10');
    const [antes, ligasAntes] = [await casas(), await ligas()];
    await correr('up');
    expect(await casas()).toEqual(antes);
    expect(await ligas()).toEqual(ligasAntes);
    const de = await edificioDe(a);
    expect(de).toMatchObject({ nombre: 'Torre Ébano', norm: 'ebano', calle: c }); // la forma más usada
    expect([(await edificioDe(b)).id, (await edificioDe(d)).id]).toEqual([de.id, de.id]);
    expect([await edificioDe(sola), await edificioDe(vacia)]).toEqual([undefined, undefined]);
    expect(await sinLigar()).toBe(0);
    // La app y el dueño siguen sujetos a la RLS, y no se puede borrar.
    expect(await filas("SELECT relname FROM pg_class WHERE relname IN ('calles', 'unidades', 'colonias', 'edificios') AND relrowsecurity AND relforcerowsecurity ORDER BY 1")).toHaveLength(4);
    expect(await filas("SELECT t, has_table_privilege('keyloop_app', t, 'DELETE') AS d FROM unnest(ARRAY['colonias', 'edificios']) t")).toEqual([{ t: 'colonias', d: false }, { t: 'edificios', d: false }]);
  });

  it.each([
    ['una casa queda sin ligar', 'NEW.edificio_id := NULL', /sin ligar/],
    ['cambia un dato de una casa', "NEW.interior := 'otro'", /cambió datos/],
  ])('AC-2: si %s, falla y revierte completa', async (_, sabotaje, mensaje) => {
    await correr('down');
    await db.query(`CREATE FUNCTION sabotaje() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.clave = 'UNO-A-101' THEN ${sabotaje}; END IF; RETURN NEW; END $$`);
    await db.query('CREATE TRIGGER sabotaje BEFORE UPDATE ON unidades FOR EACH ROW EXECUTE FUNCTION sabotaje()');
    const antes = await casas();
    await expect(correr('up')).rejects.toMatchObject({ code: '55000', message: expect.stringMatching(mensaje) });
    expect(await casas()).toEqual(antes);
    expect((await filas("SELECT to_regclass('edificios') AS e, to_regclass('colonias') AS c"))[0]).toEqual({ e: null, c: null });
  });

  it('AC-2b: al cambiar un edificio de calle sus casas lo siguen, activo o en baja, sin crear otro', async () => {
    const [uno, dos] = [await calle('Calle Fresno', 'FRE'), await calle('Calle Cedro', 'CED')];
    for (const estado of ['activa', 'baja']) {
      const u = await casa(uno, `Torre ${estado}`, '1', `FRE-${estado}-1`, estado);
      const e = await edificioDe(u);
      await db.query('UPDATE edificios SET estado = $2 WHERE id = $1', [e.id, estado]);
      const cuantos = (await filas('SELECT count(*)::int AS n FROM edificios'))[0].n;
      await app.query('UPDATE edificios SET calle_id = $2 WHERE id = $1', [e.id, dos]); // con la RLS puesta, como lo hará la app
      expect(await edificioDe(u)).toEqual({ ...e, calle: dos });
      expect((await filas('SELECT calle_id FROM unidades WHERE id = $1', [u]))[0].calle_id).toBe(dos);
      expect((await filas('SELECT count(*)::int AS n FROM edificios'))[0].n).toBe(cuantos);
    }
    expect(await sinLigar()).toBe(0);
  });

  it('AC-2c y AC-4: los únicos solo cuentan lo activo; la misma calle cabe en dos colonias; una casa no va en un edificio de otra calle', async () => {
    const c = await calle('Calle Pino', 'PIN');
    const baja = await casa(c, 'A', '1', 'PIN-A-1', 'baja');
    const activa = await casa(c, 'A', '1', 'PIN-A-1');
    await expect(casa(c, 'A', '1', 'PIN-A-1')).rejects.toMatchObject({ code: '23505' });
    await expect(db.query("UPDATE unidades SET estado = 'activa' WHERE id = $1", [baja])).rejects.toMatchObject({ code: '23505' });
    await expect(calle('Calle Pino', 'PI2')).rejects.toMatchObject({ code: '23505' }); // las dos sin colonia
    const colonias = await filas("INSERT INTO colonias (empresa_id, privada_id, nombre, nombre_norm) VALUES ($1, $2, 'Norte', 'norte'), ($1, $2, 'Sur', 'sur') RETURNING id", [empresa, norte]);
    const enColonia = (id: string) => db.query("INSERT INTO calles (empresa_id, privada_id, colonia_id, nombre, nombre_norm, clave_corta) VALUES ($1, $2, $3, 'Calle Pino', 'calle pino', 'P')", [empresa, norte, id]);
    for (const x of colonias) await enColonia(x.id);
    await expect(enColonia(colonias[0].id)).rejects.toMatchObject({ code: '23505' });
    const otra = await edificioDe(await casa(await calle('Calle Olmo', 'OLM'), 'Z', '1', 'OLM-Z-1'));
    await expect(db.query('UPDATE unidades SET edificio_id = $2 WHERE id = $1', [activa, otra.id])).rejects.toMatchObject({ code: '23503' });
  });

  it('AC-3: lo que escribe la API anterior queda ligado: alta, edición, mover a otra calle y altas de importación', async () => {
    const [uno, dos] = [await calle('Calle Roble', 'ROB'), await calle('Calle Sauce', 'SAU')];
    const alta = async (edificio: string | null, interior: string, clave: string) =>
      (await app.query('INSERT INTO unidades (empresa_id, privada_id, calle_id, edificio, interior, clave, busqueda) VALUES ($1, $2, $3, $4, $5, $6, $6) ON CONFLICT DO NOTHING RETURNING id', [empresa, norte, uno, edificio, interior, clave])).rows[0]?.id as string;
    const a = await alta('Torre B', '1', 'ROB-B-1');
    const b = await alta('b', '2', 'ROB-B-2');
    const sola = await alta(null, '3', 'ROB-3');
    expect(await alta('Torre B', '1', 'ROB-B-1')).toBeUndefined(); // su ON CONFLICT DO NOTHING no nombra índice: sirve con el parcial
    const eB = await edificioDe(a);
    expect([eB.norm, (await edificioDe(b)).id, await edificioDe(sola)]).toEqual(['b', eB.id, undefined]);
    // Editar: otro edificio; y uno que ya existe.
    const editar = (id: string, calleId: string, edificio: string | null, clave: string) => app.query('UPDATE unidades SET calle_id = $2, edificio = $3, clave = $4 WHERE id = $1', [id, calleId, edificio, clave]);
    await editar(b, uno, 'Torre C', 'ROB-C-2');
    expect((await edificioDe(b)).norm).toBe('c');
    await editar(b, uno, 'Edificio B', 'ROB-B-2');
    expect((await edificioDe(b)).id).toBe(eB.id);
    // Mover: solo cambia la calle.
    const claves: [string, string][] = [[a, 'SAU-B-1'], [b, 'SAU-B-2'], [sola, 'SAU-3']];
    for (const [id, clave] of claves) await app.query('UPDATE unidades SET calle_id = $2, clave = $3 WHERE id = $1', [id, dos, clave]);
    expect(await edificioDe(a)).toMatchObject({ norm: 'b', calle: dos });
    expect((await edificioDe(b)).id).toBe((await edificioDe(a)).id);
    expect(await edificioDe(sola)).toBeUndefined();
    expect(await sinLigar()).toBe(0);
  });

  it('el trigger y la app normalizan igual el nombre de un edificio', async () => {
    const nombres = ['Torre B', 'TORRE  Ébano', 'Edif. 3', 'edif 3', 'Bloque\tÑandú', 'torre', 'Torre', ' B ', 'B\u00a0 1', 'torre\u00a0b', 'ÁÉÍÓÚÜ', 'Ø-9', 'Edificio Torre 4', 'torreb', 'Straße', 'Č 2'];
    const [{ x }] = await filas('SELECT array_agg(edificio_norm(n) ORDER BY i) AS x FROM unnest($1::text[]) WITH ORDINALITY t (n, i)', [nombres]);
    expect(x).toEqual(nombres.map(normalizarEdificio));
  });

  it('down regresa el nombre a las casas y el esquema anterior; se niega si perdería colonias, datos del edificio o claves repetidas', async () => {
    const c = await calle('Calle Nogal', 'NOG');
    const u = await casa(c, 'Torre 1', '1', 'NOG-1-1');
    const niega = async (sql: string, deshacer: string) => {
      await db.query(sql);
      await expect(correr('down')).rejects.toMatchObject({ code: '55000' });
      await db.query(deshacer);
    };
    await niega(`INSERT INTO colonias (empresa_id, privada_id, nombre, nombre_norm) VALUES ('${empresa}', '${norte}', 'Norte', 'norte')`, 'DELETE FROM colonias');
    await niega('UPDATE edificios SET dentro_fraccionamiento = true', 'UPDATE edificios SET dentro_fraccionamiento = NULL');
    const repetida = await casa(c, 'Torre 1', '1', 'NOG-1-1', 'baja');
    await niega('SELECT 1', `DELETE FROM unidades WHERE id = '${repetida}'`);
    await db.query("UPDATE edificios SET nombre = 'Torre Uno' WHERE id = (SELECT edificio_id FROM unidades WHERE id = $1)", [u]);
    await correr('down');
    expect((await filas('SELECT edificio FROM unidades WHERE id = $1', [u]))[0].edificio).toBe('Torre Uno');
    expect((await filas("SELECT indexdef FROM pg_indexes WHERE indexname IN ('calles_nombre_uq', 'unidades_clave_uq') ORDER BY indexname")).map((x) => x.indexdef.replace(/.* USING /, ''))).toEqual([
      "btree (privada_id, nombre_norm) WHERE (estado = 'activa'::text)", 'btree (privada_id, clave)',
    ]);
    await correr('up');
    expect(await sinLigar()).toBe(0);
  });

  it('5,000 casas se migran en segundos', async () => {
    await correr('down');
    await db.query(
      `WITH c AS (INSERT INTO calles (empresa_id, privada_id, nombre, nombre_norm, clave_corta) SELECT $1, $2, 'Ficticia ' || i, 'ficticia ' || i, 'F' || i FROM generate_series(1, 14) i RETURNING id, clave_corta)
       INSERT INTO unidades (empresa_id, privada_id, calle_id, edificio, interior, clave, busqueda)
       SELECT $1, $2, c.id, 'Torre ' || e, i::text, c.clave_corta || '-' || e || '-' || i, 'ficticia ' || e || ' ' || i FROM c, generate_series(1, 13) e, generate_series(1, 28) i`, [empresa, norte]);
    const t0 = Date.now();
    await correr('up');
    const ms = Date.now() - t0;
    if (process.env.TEST_LOG) process.stderr.write(`migración con 5,096 casas: ${ms} ms\n`);
    expect(ms).toBeLessThan(10_000);
    expect([await sinLigar(), (await filas('SELECT count(*)::int AS n FROM edificios'))[0].n]).toEqual([0, 14 * 13 + 2]);
  });
});
