import type { INestApplication } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';
import type { QueryRunner } from 'typeorm';
import { sha256 } from '../src/comun/sha256';
import { fraseValida } from '../src/core/frase';
import { FraseDelDia1797280900000 } from '../src/db/migraciones/1797280900000-frase-del-dia';
import { appHttp, cliente, entrar, escenarioHttp, esperarBloqueo } from './arnes';

/** Spec 056, E5 (AC-11): la frase del día. Las llaves se generan en cada corrida; las frases son inventadas. */
const RUTA = '/api/v1/frase-del-dia';
const FRASE = 'Una cosa a la vez también es avanzar.';
const HOY = "(now() AT TIME ZONE 'America/Mexico_City')::date";

describe('frase del día (spec 056, AC-11)', () => {
  const [llave, otra] = [randomBytes(32).toString('hex'), randomBytes(32).toString('base64url')];
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  let hoy: string;

  beforeAll(async () => {
    process.env.FRASE_CLAVE_SHA256 = `${sha256(llave)},${sha256(otra)}`;
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    hoy = (await db.query(`SELECT ${HOY}::text AS d`)).rows[0].d;
  });
  beforeEach(() => db.query('DELETE FROM frases_dia; DELETE FROM limites_residente'));
  afterAll(async () => {
    delete process.env.FRASE_CLAVE_SHA256;
    await db.end();
    await e.cerrar();
  });

  /** Como la tarea: sin cookie ni Origin. */
  const mandar = (texto: unknown, conLlave: string | null = llave, app: INestApplication = e.app) => {
    const r = cliente(app, undefined, null).put(RUTA, { texto });
    return conLlave === null ? r : r.set('Authorization', `Bearer ${conLlave}`);
  };
  const leer = async (u = 'caja.norte') => (await e.api(u).get(RUTA)).body;
  const guardadas = async () => (await db.query('SELECT fecha::text, texto FROM frases_dia')).rows;

  it('con la llave se guarda y la ven los tres roles; la segunda del día no la cambia, con ninguna de las dos llaves', async () => {
    expect(await leer()).toEqual({ fecha: hoy, texto: null });
    const r = await mandar(FRASE);
    expect([r.status, r.body, r.headers['cache-control']]).toEqual([200, { fecha: hoy, creada: true }, 'no-store']);
    for (const u of ['caja.norte', 'super.norte', 'admin.demo']) expect([u, await leer(u)]).toEqual([u, { fecha: hoy, texto: FRASE }]);
    for (const x of [llave, otra]) expect((await mandar('Otra frase distinta para hoy.', x)).body).toEqual({ fecha: hoy, creada: false });
    expect(await guardadas()).toEqual([{ fecha: hoy, texto: FRASE }]);
  });

  it('con varios envíos a la vez gana uno solo; el que llega mientras otro no termina espera y no lo cambia', async () => {
    const frases = Array.from({ length: 12 }, (_, i) => `Frase inventada número ${i} de la prueba.`);
    const rs = await Promise.all(frases.map((x) => mandar(x)));
    expect(rs.map((r) => r.status)).toEqual(frases.map(() => 200));
    const ganadoras = frases.filter((_, i) => rs[i].body.creada);
    expect(ganadoras).toHaveLength(1);
    expect((await leer()).texto).toBe(ganadoras[0]);

    await db.query('DELETE FROM frases_dia');
    const primera = new Client({ connectionString: e.base.urlApp });
    await primera.connect();
    try {
      await primera.query('BEGIN');
      expect((await primera.query('SELECT * FROM frase_registrar($1)', [FRASE])).rows).toEqual([{ fecha: hoy, creada: true }]);
      const segunda = mandar('La que llegó después de la otra.').then((r) => r.body);
      await esperarBloqueo(db);
      await primera.query('COMMIT');
      expect(await segunda).toEqual({ fecha: hoy, creada: false });
    } finally {
      await primera.end();
    }
    expect((await leer()).texto).toBe(FRASE);
  });

  it('sin variable: 404 aunque la llave sea buena; leer sigue funcionando', async () => {
    const claves = process.env.FRASE_CLAVE_SHA256;
    delete process.env.FRASE_CLAVE_SHA256;
    const apagada = await appHttp(e.base.urlApp);
    try {
      for (const x of [llave, null]) expect((await mandar(FRASE, x, apagada)).status).toBe(404);
      expect((await (await entrar(apagada, 'caja.norte')).api.get(RUTA)).body).toEqual({ fecha: hoy, texto: null });
    } finally {
      process.env.FRASE_CLAVE_SHA256 = claves;
      await apagada.close();
    }
    expect(await guardadas()).toEqual([]);
  });

  it('llave mala, sin llave o con sesión del panel: 401; la llave no abre ninguna otra ruta', async () => {
    for (const x of [randomBytes(32).toString('hex'), sha256(llave), 'corta', null]) expect([x, (await mandar(FRASE, x)).status]).toEqual([x, 401]);
    for (const u of ['caja.norte', 'admin.demo']) expect([u, (await e.api(u).put(RUTA, { texto: FRASE })).status]).toEqual([u, 401]);
    expect(await guardadas()).toEqual([]);

    // Con el Origin de la web, para que lo que falte sea la sesión. También leer la frase pide sesión.
    const web = cliente(e.app);
    const con = (r: ReturnType<typeof web.get>) => r.set('Authorization', `Bearer ${llave}`);
    for (const r of [con(web.get(RUTA)), con(web.get('/api/v1/titulares')), con(web.get('/api/v1/tickets/mi-resumen')), con(web.get('/api/v1/usuarios')), con(web.post('/api/v1/tickets', {})), con(web.put('/api/v1/sesion/privada', {}))]) {
      expect((await r).status).toBe(401);
    }
  });

  it('20 llaves malas de una red en 10 minutos: 429 con `reintentarEn`; la buena siempre pasa', async () => {
    const mala = randomBytes(32).toString('hex');
    for (let i = 0; i < 20; i++) expect((await mandar(FRASE, mala)).status).toBe(401);
    const r = await mandar(FRASE, mala);
    expect([r.status, r.body.codigo, r.body.detalles]).toEqual([429, 'DEMASIADOS_INTENTOS', { reintentarEn: expect.any(Number) }]);
    expect((await mandar(FRASE)).body).toEqual({ fecha: hoy, creada: true });
  });

  it('422 a lo que no cumple, sin guardar ni corregir; 400 a otra forma, 413 a un cuerpo grande y 415 si no es JSON', async () => {
    const malas = ['Hola <b>equipo</b> de hoy', 'Visita https://ejemplo.test hoy', 'Visita ejemplo.test hoy mismo', 'Primera línea\nsegunda línea', `A${'b'.repeat(120)}`, 'Muy corta', ` ${FRASE}`, 'Un buen día para todos 😀', ''];
    for (const x of malas) {
      const r = await mandar(x);
      expect([x, r.status, r.body.codigo]).toEqual([x, 422, 'FRASE_INVALIDA']);
    }
    for (const x of [undefined, null, 5, [FRASE], { a: 1 }]) expect([x, (await mandar(x)).status]).toEqual([x, 400]);
    const cruda = (tipo: string, cuerpo: string) => cliente(e.app, undefined, null).put(RUTA).set('Authorization', `Bearer ${llave}`).set('Content-Type', tipo).send(cuerpo);
    expect((await cruda('application/json', JSON.stringify({ texto: FRASE, fecha: '2026-01-01' }))).status).toBe(400);
    expect((await cruda('application/json', JSON.stringify({ texto: 'a'.repeat(3000) }))).status).toBe(413);
    expect((await cruda('text/plain', FRASE)).status).toBe(415);
    expect(await guardadas()).toEqual([]);
    expect((await mandar(`A${'ñ'.repeat(119)}`)).body.creada).toBe(true); // 120 caracteres, más de 120 bytes
  });

  it('retirada con el SQL del README deja de salir y ese día no entra otra', async () => {
    const sql = /```sql\n(UPDATE frases_dia[^`]+)```/.exec(readFileSync(join(__dirname, '../README.md'), 'utf8'))?.[1] as string;
    await mandar(FRASE);
    expect((await leer()).texto).toBe(FRASE);
    expect((await db.query(sql)).rowCount).toBe(1);
    expect(await leer()).toEqual({ fecha: hoy, texto: null });
    expect((await mandar('Otra frase distinta para hoy.')).body).toEqual({ fecha: hoy, creada: false });
    expect(await leer()).toEqual({ fecha: hoy, texto: null });
  });

  it('la de ayer no sale hoy; el día es el de America/Mexico_City sin importar la zona de la conexión', async () => {
    await db.query(`INSERT INTO frases_dia (fecha, texto) VALUES (${HOY} - 1, 'La frase inventada de ayer.')`);
    expect(await leer()).toEqual({ fecha: hoy, texto: null });
    // Entre estas dos zonas siempre hay un cambio de día.
    for (const zona of ['Pacific/Kiritimati', 'Etc/GMT+12']) {
      await db.query('BEGIN');
      await db.query(`SET LOCAL timezone = '${zona}'`);
      const [f] = (await db.query('SELECT fecha FROM frase_registrar($1)', [FRASE])).rows;
      await db.query('ROLLBACK');
      expect([zona, f.fecha]).toEqual([zona, hoy]);
    }
    expect((await db.query("SELECT prosrc LIKE '%America/Mexico_City%' AS si FROM pg_proc WHERE proname = 'frase_registrar'")).rows).toEqual([{ si: true }]);
  });

  it('ni la llave ni la cabecera llegan al log, tampoco en un error del servidor', async () => {
    const lineas: string[] = [];
    const anota = (...x: unknown[]) => void lineas.push(x.map((y) => (y instanceof Error ? `${y.stack}` : typeof y === 'string' ? y : JSON.stringify(y))).join(' '));
    const salidas = [jest.spyOn(process.stdout, 'write'), jest.spyOn(process.stderr, 'write')].map((s) => s.mockImplementation((x) => (anota(String(x)), true)));
    e.app.useLogger({ log: anota, error: anota, warn: anota, debug: anota, verbose: anota, fatal: anota });
    const mala = randomBytes(32).toString('hex');
    try {
      await mandar(FRASE, mala);
      await mandar('corta');
      await cliente(e.app, undefined, null).put(RUTA).set('Authorization', `Bearer ${llave}`).set('Content-Type', 'application/json').send('{"texto": ');
      await db.query('REVOKE EXECUTE ON FUNCTION frase_registrar(text) FROM keyloop_app');
      expect((await mandar(FRASE)).status).toBe(500);
    } finally {
      await db.query('GRANT EXECUTE ON FUNCTION frase_registrar(text) TO keyloop_app');
      e.app.useLogger(false);
      salidas.forEach((s) => s.mockRestore());
    }
    const todo = lineas.join('\n');
    expect(todo).toMatch(/permission denied for function frase_registrar/);
    for (const x of [llave, mala, sha256(llave), 'Bearer', 'uthorization']) expect(todo).not.toContain(x);
  });

  describe('en la base', () => {
    it('la app lee con contexto del panel, y no inserta, cambia ni borra; el CHECK admite y rechaza los mismos caracteres que la API', async () => {
      await mandar(FRASE);
      const app = new Client({ connectionString: e.base.urlApp });
      await app.connect();
      try {
        for (const sql of [`INSERT INTO frases_dia (fecha, texto) VALUES ('2020-01-01', '${FRASE}')`, "UPDATE frases_dia SET retirada_en = now()", 'DELETE FROM frases_dia']) {
          await expect(app.query(sql)).rejects.toMatchObject({ code: '42501' });
        }
        expect((await app.query('SELECT 1 FROM frases_dia')).rowCount).toBe(0);
      } finally {
        await app.end();
      }
      // Todo el Latin-1 y lo tipográfico, uno por uno, entre letras.
      const caracteres = [...Array.from({ length: 0x250 - 1 }, (_, i) => i + 1), ...Array.from({ length: 0x70 }, (_, i) => 0x2000 + i), 0x1f600].map((c) => String.fromCodePoint(c));
      const [{ mal }] = (await db.query(
        "SELECT array_agg(c) FILTER (WHERE (('Prueba a' || c || ' aa') !~ '[^A-Za-z0-9ÁÉÍÓÚÜÑáéíóúüñ .,;:¡!¿?()«»…%-]') <> ok) AS mal FROM unnest($1::text[], $2::boolean[]) AS x(c, ok)",
        [caracteres, caracteres.map((c) => c === ' ' || fraseValida(`Prueba a${c} aa`))],
      )).rows;
      expect(mal).toBeNull();
      expect((await db.query("SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname = 'frases_dia_texto_ck'")).rows[0].d).toContain('[^A-Za-z0-9ÁÉÍÓÚÜÑáéíóúüñ .,;:¡!¿?()«»…%-]');
      for (const x of ['Hola <b>equipo</b>', 'Con salto\nde línea', 'corta', 'a'.repeat(121)]) await expect(db.query('SELECT frase_registrar($1)', [x])).rejects.toMatchObject({ constraint: 'frases_dia_texto_ck' });
    });

    it('la migración sube, baja y sube, y repetida no cambia nada', async () => {
      const owner = new Client({ connectionString: e.base.urlOwner });
      await owner.connect();
      const correr = async (sentido: 'up' | 'down') => {
        await owner.query('BEGIN');
        await new FraseDelDia1797280900000()[sentido]({ query: (sql: string) => owner.query(sql) } as unknown as QueryRunner);
        await owner.query('COMMIT');
      };
      const esquema = async () => ({
        funcion: (await db.query("SELECT pg_get_userbyid(proowner) AS de, prosecdef AS definer, proconfig AS config, has_function_privilege('public', oid, 'EXECUTE') AS todos, has_function_privilege('keyloop_app', oid, 'EXECUTE') AS app FROM pg_proc WHERE proname = 'frase_registrar'")).rows,
        tabla: (await db.query("SELECT relrowsecurity AS rls, relforcerowsecurity AS forzada FROM pg_class WHERE relname = 'frases_dia'")).rows,
        permisos: (await db.query("SELECT grantee || ' ' || privilege_type AS x FROM information_schema.table_privileges WHERE table_name = 'frases_dia' AND grantee <> 'keyloop_owner' ORDER BY 1")).rows.map((r) => r.x),
        politicas: (await db.query("SELECT policyname, permissive, cmd, roles::text, qual, with_check FROM pg_policies WHERE tablename = 'frases_dia' ORDER BY 1")).rows,
        restricciones: (await db.query("SELECT conname, pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname LIKE 'frases_dia%' ORDER BY 1")).rows,
        // `keyloop_acceso` no se queda con permiso de crear.
        crea: (await db.query("SELECT has_schema_privilege('keyloop_acceso', 'public', 'CREATE') AS x")).rows[0].x,
      });
      try {
        const antes = await esquema();
        expect(antes).toMatchObject({
          funcion: [{ de: 'keyloop_acceso', definer: true, config: ['search_path=public, pg_temp'], todos: false, app: true }], tabla: [{ rls: true, forzada: true }],
          permisos: ['keyloop_acceso INSERT', 'keyloop_acceso SELECT', 'keyloop_app SELECT'], crea: false,
        });
        await mandar(FRASE);
        await correr('up');
        expect(await esquema()).toEqual(antes);
        expect(await guardadas()).toHaveLength(1);
        for (let i = 0; i < 2; i++) {
          await correr('down');
          expect(await esquema()).toEqual({ funcion: [], tabla: [], permisos: [], politicas: [], restricciones: [], crea: false });
        }
        await correr('up');
        expect(await esquema()).toEqual(antes);
        expect((await mandar(FRASE)).body.creada).toBe(true);
      } finally {
        await owner.end();
      }
    });
  });
});
