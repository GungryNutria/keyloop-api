import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { CONSULTA_MIOS } from '../src/modulos/avisos-equipo/avisos-equipo.service';
import { AvisosEquipo1797281000000 } from '../src/db/migraciones/1797281000000-avisos-equipo';
import { crearDs, escenarioHttp } from './arnes';

const V = '/api/v1';
const R = `${V}/avisos-equipo`;
const TODOS = ['cajero', 'supervisor', 'administrador'];

describe('Avisos al equipo (spec 056, E4)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  let norte = '';
  let sur = '';

  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    ({ norte, sur } = e.ids.privadas);
    // Dos zonas distintas y sin horario de verano: la misma hora de pared es otro instante en cada una.
    await db.query("UPDATE privadas SET zona_horaria = CASE WHEN id = $1 THEN 'America/Monterrey' ELSE 'America/Tijuana' END WHERE id IN ($1, $2)", [norte, sur]);
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });
  beforeEach(async () => {
    await db.query('DELETE FROM avisos_equipo_vistos');
    await db.query('DELETE FROM avisos_equipo');
    await privada(norte);
  });

  const privada = (privadaId: string) => e.api('admin.demo').put(`${V}/sesion/privada`, { privadaId });
  const publicar = (cambios: Record<string, unknown> = {}, llave: string | null = randomUUID(), usuario = 'admin.demo') => {
    const p = e.api(usuario).post(R, { titulo: 'Aviso', texto: 'Texto de prueba', roles: TODOS, fin: '2099-01-01T19:00', ...cambios });
    return llave === null ? p : p.set('Idempotency-Key', llave);
  };
  const mios = async (usuario: string) => {
    const r = await e.api(usuario).get(`${R}/mios`);
    expect(r.status).toBe(200);
    return r.body.avisos as { id: string; titulo: string; entendido: boolean; autor: string }[];
  };
  const contar = async (tabla: string) => (await db.query(`SELECT count(*)::int AS n FROM ${tabla}`)).rows[0].n as number;

  it('solo el administrador publica y retira: cajero y supervisor reciben 403 y nada cambia', async () => {
    const { body: a } = await publicar();
    for (const u of ['caja.norte', 'super.norte']) {
      expect((await publicar({}, randomUUID(), u)).status).toBe(403);
      expect((await e.api(u).post(`${R}/${a.id}/retirar`)).status).toBe(403);
      expect((await e.api(u).get(R)).status).toBe(403);
    }
    expect(await contar('avisos_equipo')).toBe(1);
    expect((await mios('caja.norte')).map((x) => x.id)).toEqual([a.id]);
  });

  it('cada rol ve solo los suyos, de su privada, del más antiguo al más nuevo; el de otro no se puede marcar', async () => {
    const caja = (await publicar({ titulo: 'Para caja', roles: ['cajero'] })).body;
    const jefes = (await publicar({ titulo: 'Para supervisión', roles: ['supervisor', 'administrador'] })).body;
    await privada(sur);
    const otro = (await publicar({ titulo: 'De Sur' })).body;
    expect((await mios('admin.demo')).map((x) => x.id)).toEqual([otro.id]);
    await privada(norte);
    expect((await mios('caja.norte')).map((x) => x.id)).toEqual([caja.id]);
    expect((await mios('super.norte')).map((x) => x.id)).toEqual([jefes.id]);
    expect((await mios('admin.demo')).map((x) => [x.id, x.autor])).toEqual([[jefes.id, expect.any(String)]]);
    expect((await e.api('admin.demo').get(R)).body.map((x: { id: string }) => x.id)).toEqual([jefes.id, caja.id]);
    for (const id of [jefes.id, otro.id, randomUUID()]) expect((await e.api('caja.norte').post(`${R}/${id}/entendido`)).status).toBe(404);
    // Desde otra privada activa tampoco se retira.
    await privada(sur);
    expect((await e.api('admin.demo').post(`${R}/${caja.id}/retirar`)).status).toBe(404);
    expect(await contar('avisos_equipo_vistos')).toBe(0);
  });

  it('«Entendido» es por persona y repetirlo no cambia nada; el aviso sigue en la tarjeta', async () => {
    const { body: a } = await publicar();
    for (let n = 0; n < 2; n++) expect((await e.api('caja.norte').post(`${R}/${a.id}/entendido`)).status).toBe(204);
    expect(await contar('avisos_equipo_vistos')).toBe(1);
    expect((await mios('caja.norte')).map((x) => [x.id, x.entendido])).toEqual([[a.id, true]]);
    expect((await mios('super.norte')).map((x) => x.entendido)).toEqual([false]);
  });

  it('la hora es la de pared de cada privada y «ahora» el reloj del servidor', async () => {
    const enNorte = (await publicar({ inicio: '2098-03-10T08:00', fin: '2098-03-10T19:00' })).body;
    await privada(sur);
    const enSur = (await publicar({ inicio: '2098-03-10T08:00', fin: '2098-03-10T19:00' })).body;
    // Monterrey UTC-6; Tijuana en marzo, UTC-7.
    expect([enNorte.inicio, enNorte.fin]).toEqual(['2098-03-10T14:00:00.000Z', '2098-03-11T01:00:00.000Z']);
    expect([enSur.inicio, enSur.fin]).toEqual(['2098-03-10T15:00:00.000Z', '2098-03-11T02:00:00.000Z']);
    expect([enNorte.estado, await mios('admin.demo')]).toEqual(['programado', []]);
    expect((await e.api('admin.demo').post(`${R}/${enSur.id}/entendido`)).status).toBe(404);

    // Sin inicio: el instante del servidor (no el KEYLOOP_HOY de las pruebas).
    const antes = Date.now();
    const ya = (await publicar()).body;
    expect(Math.abs(new Date(ya.inicio).getTime() - antes)).toBeLessThan(60_000);
    expect(ya.estado).toBe('vigente');
  });

  it('al vencer o al retirarlo desaparece en la siguiente consulta', async () => {
    const a = (await publicar()).body;
    const b = (await publicar()).body;
    expect(await mios('caja.norte')).toHaveLength(2);
    const retirado = await e.api('admin.demo').post(`${R}/${a.id}/retirar`);
    expect([retirado.status, retirado.body.estado]).toEqual([200, 'retirado']);
    const otraVez = await e.api('admin.demo').post(`${R}/${a.id}/retirar`);
    expect([otraVez.status, otraVez.body.retiradoEn]).toEqual([200, retirado.body.retiradoEn]);
    expect((await mios('caja.norte')).map((x) => x.id)).toEqual([b.id]);
    await db.query("UPDATE avisos_equipo SET inicio = now() - interval '2 hours', fin = now() - interval '1 second' WHERE id = $1", [b.id]);
    expect(await mios('caja.norte')).toEqual([]);
    expect((await e.api('admin.demo').get(R)).body.map((x: { estado: string }) => x.estado).sort()).toEqual(['retirado', 'terminado']);
    const bitacora = (await db.query("SELECT accion, count(*)::int AS n FROM bitacora WHERE entidad = 'aviso_equipo' AND entidad_id = $1 GROUP BY accion ORDER BY accion", [a.id])).rows;
    expect(bitacora).toEqual([{ accion: 'crear', n: 1 }, { accion: 'retirar', n: 1 }]);
  });

  it('la bitácora, que lee el supervisor, no lleva el título ni el texto', async () => {
    const a = (await publicar({ titulo: 'Reservado-Titulo', texto: 'Reservado-Texto', roles: ['administrador'] })).body;
    expect((await e.api('admin.demo').post(`${R}/${a.id}/retirar`)).status).toBe(200);
    const r = await e.api('super.norte').get(`${V}/bitacora?entidad=aviso_equipo&entidadId=${a.id}`);
    expect(r.status).toBe(200);
    expect(r.body.items.map((x: { accion: string }) => x.accion).sort()).toEqual(['crear', 'retirar']);
    expect(JSON.stringify(r.body)).not.toContain('Reservado-');
    for (const x of r.body.items) expect(x.despues).toMatchObject({ roles: ['administrador'], inicio: a.inicio, fin: a.fin });
  });

  it('el largo se cuenta como en Postgres: un emoji compuesto son dos caracteres (400, nunca 500)', async () => {
    for (const cambio of [{ titulo: 'x'.repeat(59) + '⚠️' }, { texto: 'x'.repeat(279) + '⚠️' }]) {
      const r = await publicar(cambio);
      expect([r.status, r.body.codigo]).toEqual([400, 'VALIDACION']);
    }
    expect((await publicar({ titulo: 'x'.repeat(58) + '⚠️', texto: 'x'.repeat(278) + '⚠️' })).status).toBe(201);
    // Un emoji fuera del plano básico es un solo carácter, aunque JavaScript lo mida como dos.
    expect((await publicar({ titulo: '🔑'.repeat(60) })).status).toBe(201);
  });

  it('la misma llave deja un solo aviso, también a la vez y aunque ya haya terminado', async () => {
    const llave = randomUUID();
    const rs = await Promise.all([1, 2, 3, 4].map(() => publicar({}, llave)));
    expect(rs.map((r) => r.status)).toEqual([201, 201, 201, 201]);
    expect(new Set(rs.map((r) => r.body.id)).size).toBe(1);
    expect(await contar('avisos_equipo')).toBe(1);
    expect((await db.query("SELECT count(*)::int AS n FROM bitacora WHERE entidad_id = $1", [rs[0].body.id])).rows[0].n).toBe(1);
    await db.query("UPDATE avisos_equipo SET inicio = now() - interval '2 hours', fin = now() - interval '1 hour'");
    const reintento = await publicar({ fin: '2000-01-01T00:00' }, llave);
    expect([reintento.status, reintento.body.id, reintento.body.estado]).toEqual([201, rs[0].body.id, 'terminado']);
  });

  it('valida los campos: fin pasado o antes del inicio 422; lo demás 400', async () => {
    const de = async (cambios: Record<string, unknown>, llave: string | null = randomUUID()) => {
      const r = await publicar(cambios, llave);
      return [r.status, r.body.codigo];
    };
    expect(await de({ fin: '2020-01-01T10:00' })).toEqual([422, 'FIN_PASADO']);
    expect(await de({ inicio: '2098-01-02T10:00', fin: '2098-01-02T10:00' })).toEqual([422, 'FIN_ANTES_DE_INICIO']);
    const malos = [
      { titulo: '  ' }, { titulo: 'x'.repeat(61) }, { texto: '' }, { texto: 'x'.repeat(281) }, { roles: [] }, { roles: ['residente'] }, { roles: ['cajero', 'cajero'] }, { roles: 'cajero' },
      { fin: undefined }, { fin: null }, { fin: '2099-01-01T19:00Z' }, { fin: '2099-02-30T10:00' }, { fin: '2099-01-01' }, { inicio: '' }, { inicio: '2099-13-01T10:00' }, { otro: 1 },
    ];
    for (const m of malos) expect([m, ...(await de(m))]).toEqual([m, 400, 'VALIDACION']);
    expect(await de({}, null)).toEqual([400, 'VALIDACION']);
    expect(await de({}, 'x'.repeat(101))).toEqual([400, 'VALIDACION']);
    expect(await contar('avisos_equipo')).toBe(0);
    expect((await publicar({ titulo: 'x'.repeat(60), texto: 'x'.repeat(280), inicio: null })).status).toBe(201);
  });

  it('la RLS sola: cada rol lee los suyos, nadie más que el administrador escribe y el texto no se edita', async () => {
    const jefes = (await publicar({ roles: ['supervisor'] })).body;
    const app = new Client({ connectionString: e.base.urlApp });
    await app.connect();
    try {
      const como = async (rol: string, privadaId: string, sql: string) => {
        await app.query('BEGIN');
        try {
          await app.query("SELECT set_config('app.empresa_id', $1, true), set_config('app.privadas', $2, true), set_config('app.rol', $3, true)", [e.ids.empresas.innovaccess, `{${privadaId}}`, rol]);
          return (await app.query(sql)).rowCount;
        } finally {
          await app.query('ROLLBACK');
        }
      };
      const leer = 'SELECT 1 FROM avisos_equipo';
      expect([await como('supervisor', norte, leer), await como('administrador', norte, leer), await como('cajero', norte, leer), await como('supervisor', sur, leer), await como('residente', norte, leer)]).toEqual([1, 1, 0, 0, 0]);
      for (const rol of ['cajero', 'supervisor']) expect(await como(rol, norte, 'UPDATE avisos_equipo SET retirado_en = now(), retirado_por = creado_por')).toBe(0);
      await expect(como('administrador', norte, "UPDATE avisos_equipo SET titulo = 'otro'")).rejects.toMatchObject({ code: '42501' });
      await expect(como('administrador', norte, 'DELETE FROM avisos_equipo')).rejects.toMatchObject({ code: '42501' });
      const copiar = `INSERT INTO avisos_equipo (empresa_id, privada_id, creado_por, titulo, texto, roles, inicio, fin, idempotency_key)
        SELECT empresa_id, privada_id, creado_por, titulo, texto, roles, inicio, fin, 'otra' FROM avisos_equipo WHERE id = '${jefes.id}'`;
      await expect(como('supervisor', norte, copiar)).rejects.toMatchObject({ code: '42501' });
    } finally {
      await app.end();
    }
  });

  describe('AC-8: X-Sondeo no cuenta como actividad', () => {
    const sesion = async () => (await db.query("SELECT s.id, s.ultima_actividad AS u FROM sesiones s JOIN usuarios u ON u.id = s.usuario_id WHERE u.usuario = 'caja.norte' ORDER BY s.creada_en DESC LIMIT 1")).rows[0] as { id: string; u: Date };
    const hace = async (intervalo: string) => {
      const { id } = await sesion();
      await db.query('UPDATE sesiones SET ultima_actividad = now() - $2::interval WHERE id = $1', [id, intervalo]);
      return (await sesion()).u.getTime();
    };
    const sondear = (ruta = `${R}/mios`) => e.api('caja.norte').get(ruta).set('X-Sondeo', '1');

    it('no la renueva en ninguna ruta; una petición normal sí; con solo sondeo vence a las 4 h', async () => {
      const antes = await hace('3 hours 59 minutes');
      for (const ruta of [`${R}/mios`, `${V}/tarifas/vigente`, `${V}/sesion`]) {
        expect((await sondear(ruta)).status).toBeLessThan(400);
        expect((await sesion()).u.getTime()).toBe(antes);
      }
      expect((await e.api('caja.norte').get(`${R}/mios`).set('X-Sondeo', '0')).status).toBe(200);
      expect((await sesion()).u.getTime()).toBeGreaterThan(antes);

      await hace('4 hours 1 second');
      expect((await sondear()).status).toBe(401);
      expect((await e.api('caja.norte').get(`${R}/mios`)).status).toBe(401);
      await hace('1 minute');
    });

    it('con el encabezado siguen las demás revisiones: usuario inactivo, sesión expirada y permiso', async () => {
      expect((await sondear(R)).status).toBe(403);
      await db.query("UPDATE usuarios SET activo = false WHERE usuario = 'caja.norte'");
      expect((await sondear()).status).toBe(401);
      await db.query("UPDATE usuarios SET activo = true WHERE usuario = 'caja.norte'");
      const { id } = await sesion();
      const [{ expira_en }] = (await db.query('SELECT expira_en FROM sesiones WHERE id = $1', [id])).rows;
      await db.query('UPDATE sesiones SET expira_en = now() WHERE id = $1', [id]);
      expect((await sondear()).status).toBe(401);
      await db.query('UPDATE sesiones SET expira_en = $2 WHERE id = $1', [id, expira_en]);
      expect((await sondear()).status).toBe(200);
    });
  });

  it('la migración se revierte y se repite sin avisos; con avisos falla y no toca nada', async () => {
    const ds = crearDs(e.base.urlOwner);
    await ds.initialize();
    const qr = ds.createQueryRunner();
    try {
      await publicar();
      const migracion = new AvisosEquipo1797281000000();
      await qr.startTransaction();
      await expect(migracion.down(qr)).rejects.toMatchObject({ driverError: { code: '55000' } });
      await qr.rollbackTransaction();
      expect(await contar('avisos_equipo')).toBe(1);
      await db.query('DELETE FROM avisos_equipo');
      await qr.startTransaction();
      await migracion.down(qr);
      await migracion.up(qr);
      await qr.rollbackTransaction();
    } finally {
      await qr.release();
      await ds.destroy();
    }
  });

  it('la consulta del sondeo usa el índice de vigentes con miles de avisos viejos', async () => {
    const [{ id: admin }] = (await db.query("SELECT id FROM usuarios WHERE usuario = 'admin.demo'")).rows;
    await db.query(
      `INSERT INTO avisos_equipo (empresa_id, privada_id, creado_por, titulo, texto, roles, inicio, fin, idempotency_key)
       SELECT $1, $2, $3, 'Viejo', 'Texto', '{cajero}', now() - interval '2 days', now() - interval '1 day', 'viejo-' || g FROM generate_series(1, 20000) g`,
      [e.ids.empresas.innovaccess, norte, admin],
    );
    await publicar();
    await db.query('ANALYZE avisos_equipo');
    const app = new Client({ connectionString: e.base.urlApp });
    await app.connect();
    try {
      await app.query('BEGIN');
      await app.query("SELECT set_config('app.empresa_id', $1, true), set_config('app.privadas', $2, true), set_config('app.rol', 'cajero', true)", [e.ids.empresas.innovaccess, `{${norte}}`]);
      const { rows } = await app.query(`EXPLAIN (ANALYZE, BUFFERS) ${CONSULTA_MIOS}`, [norte, 'cajero', admin]);
      const plan = rows.map((r) => r['QUERY PLAN'] as string).join('\n');
      console.info(plan);
      expect(plan).toContain('avisos_equipo_vigentes');
      expect(plan).not.toContain('Seq Scan on avisos_equipo a');
      await app.query('ROLLBACK');
    } finally {
      await app.end();
    }
  });
});
