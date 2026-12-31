import { Client } from 'pg';
import { derivarUnidad } from '../src/core/unidad';
import ExcelJS from 'exceljs';
import { conDesde, escenarioHttp, esperarBloqueo } from './arnes';

const V = '/api/v1';
interface Previa { domicilios: number; residentes: number; movimientos: { filas: Record<string, unknown>[] }[]; coincidencias: { nivel: string; origen: { id: string }; destino: { id: string } }[]; repetidos: { mismoDomicilio: boolean; origen: Record<string, unknown>; destino: Record<string, unknown> }[]; dentroDistinto: unknown[]; sinDestino: unknown[]; listo: boolean; huella: string }
type Ref = { nivel: string; id: string };

/** Spec 058 (E4): configurar, mover y dar de baja domicilios. Todo es inventado. */
describe('configurar domicilios (spec 058, E4)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  let norte: string;
  let calleUno: string;
  let casaMaria: string;
  const admin = () => e.api('admin.demo');
  const caja = () => e.api('caja.norte');
  const filas = async (sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows;
  const ok = async (r: PromiseLike<{ status: number; body: unknown }>) => {
    const x = await r;
    expect([x.status, (x.body as { codigo?: string }).codigo]).toEqual([expect.any(Number), undefined]);
    return x.body as { id: string } & Record<string, never>;
  };
  const colonia = async (nombre: string) => (await ok(admin().post(`${V}/colonias`, { nombre }))).id;
  const calle = async (nombre: string, claveCorta: string, coloniaId?: string) => (await ok(admin().post(`${V}/calles`, { nombre, claveCorta, coloniaId }))).id;
  const edificio = async (calleId: string, nombre: string, dentroFraccionamiento?: boolean) => (await ok(admin().post(`${V}/calles/${calleId}/edificios`, { nombre, dentroFraccionamiento }))).id;
  const casa = async (calleId: string, edificioId: string | null, interior: string) => (await ok(admin().post(`${V}/unidades`, { calleId, interior, ...(edificioId ? { edificioId } : { sinEdificio: true }) }))).id;
  const vecino = async (unidadId: string, nombre = 'Vecino Inventado') => (await filas(
    `INSERT INTO titulares (empresa_id, privada_id, tipo, nombre, busqueda, unidad_id, tenencia, celular) SELECT empresa_id, privada_id, 'residente', $2, lower($2), id, 'propietario', '87' || lpad((random() * 99999999)::int::text, 8, '0') FROM unidades WHERE id = $1 RETURNING id`, [unidadId, nombre]))[0].id as string;
  const mov = (origen: Ref, destino: Ref) => ({ origen, destino });
  const r = (nivel: string, id: string): Ref => ({ nivel, id });
  const previa = async (d: object): Promise<Previa> => {
    const x = await admin().post(`${V}/domicilios/mover/vista-previa`, d);
    expect([x.status, x.body.codigo]).toEqual([200, undefined]);
    return x.body;
  };
  const aplicar = (d: object, huella: string) => admin().post(`${V}/domicilios/mover`, { ...d, huella });
  const mover = async (d: object) => {
    const x = await aplicar(d, (await previa(d)).huella);
    expect([x.status, x.body.codigo]).toEqual([200, undefined]);
    return x.body;
  };
  const foto = async (...tablas: string[]) => {
    const res: Record<string, string> = {};
    for (const t of tablas.length ? tablas : ['colonias', 'calles', 'edificios', 'unidades', 'titulares', 'tags', 'tickets', 'ticket_renglones', 'bitacora']) res[t] = (await filas(`SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) AS h FROM ${t} x`))[0].h;
    return res;
  };
  const enOtra = async (fn: (tx: Client) => Promise<void>) => {
    const tx = new Client({ connectionString: e.base.urlAdmin });
    await tx.connect();
    try {
      await fn(tx);
    } finally {
      await tx.end();
    }
  };

  beforeEach(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte']);
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    ({ norte } = e.ids.privadas);
    [{ id: calleUno }] = await filas('SELECT id FROM calles WHERE privada_id = $1', [norte]);
    [{ unidad_id: casaMaria }] = await filas('SELECT unidad_id FROM titulares WHERE id = $1', [e.ids.titulares.maria]);
  });
  afterEach(async () => {
    try {
    // Clave y búsqueda salen siempre de sus relaciones; nadie vive en una casa en baja; nada activo cuelga de algo en baja.
    const malas = (await filas('SELECT u.clave, u.busqueda, u.interior, u.edificio, e.nombre AS real, c.nombre, c.clave_corta FROM unidades u JOIN calles c ON c.id = u.calle_id LEFT JOIN edificios e ON e.id = u.edificio_id')).filter((u) => {
      const d = derivarUnidad({ nombre: u.nombre, claveCorta: u.clave_corta }, u.real, u.interior);
      return d.clave !== u.clave || d.busqueda !== u.busqueda || u.edificio !== u.real;
    });
    expect(malas).toEqual([]);
    expect(await filas("SELECT t.nombre FROM titulares t JOIN unidades u ON u.id = t.unidad_id WHERE t.estado = 'activo' AND u.estado = 'baja'")).toEqual([]);
    expect(await filas(`SELECT 'edificio' AS n, e.nombre FROM edificios e JOIN calles c ON c.id = e.calle_id WHERE e.estado = 'activa' AND c.estado = 'baja'
      UNION ALL SELECT 'calle', c.nombre FROM calles c JOIN colonias o ON o.id = c.colonia_id WHERE c.estado = 'activa' AND o.estado = 'baja'`)).toEqual([]);
    expect(await filas(`SELECT u.clave FROM unidades u JOIN calles c ON c.id = u.calle_id LEFT JOIN edificios e ON e.id = u.edificio_id LEFT JOIN colonias o ON o.id = c.colonia_id
      WHERE u.estado = 'activa' AND 'baja' IN (c.estado, e.estado, o.estado)`)).toEqual([]);
    } finally {
      await db.end();
      await e.cerrar();
    }
  });

  it('AC-30 a AC-32: la primera colonia, el primer edificio y la casa suelta son del administrador y no tocan lo que había', async () => {
    const antes = await foto('unidades', 'titulares', 'calles');
    const o = await admin().post(`${V}/colonias`, { nombre: ' Las Lomas ' });
    expect([o.status, o.body]).toEqual([201, { id: expect.any(String), nombre: 'Las Lomas', calles: 0, unidades: 0, residentes: 0 }]);
    expect(await foto('unidades', 'titulares', 'calles')).toEqual(antes);
    expect((await caja().get(`${V}/calles?detalle=true`)).body).toMatchObject([{ id: calleUno, coloniaId: null, residentes: 3 }]);
    const dos = await admin().post(`${V}/colonias`, { nombre: 'LAS LOMAS' });
    expect([dos.status, dos.body.codigo, dos.body.detalles]).toEqual([409, 'COLONIA_DUPLICADA', { existente: { id: o.body.id, nombre: 'Las Lomas' } }]);
    expect((await admin().patch(`${V}/colonias/${o.body.id}`, { nombre: 'Lomas' })).body).toEqual({ id: o.body.id, nombre: 'Lomas' });

    // Calle sin clave corta: la pone el servidor. Con casas sueltas y su primer edificio.
    const c = (await admin().post(`${V}/calles`, { nombre: 'Privada Olivo', coloniaId: o.body.id })).body;
    expect(c).toMatchObject({ claveCorta: 'PRIVADAOLI', unidades: 0 });
    const suelta = (await ok(caja().post(`${V}/unidades`, { calleId: c.id, interior: '7' }))).id;
    const [fila] = await filas('SELECT * FROM unidades WHERE id = $1', [suelta]);
    const ed = await admin().post(`${V}/calles/${c.id}/edificios`, { nombre: 'Torre A', dentroFraccionamiento: true });
    expect([ed.status, ed.body]).toEqual([201, { id: expect.any(String), nombre: 'Torre A', dentroFraccionamiento: true, unidades: 0, residentes: 0 }]);
    expect(await filas('SELECT * FROM unidades WHERE id = $1', [suelta])).toEqual([fila]);
    expect((await admin().post(`${V}/calles/${c.id}/edificios`, { nombre: 'edificio a' })).body.codigo).toBe('EDIFICIO_DUPLICADO');
    const agregar = (d: object, u: string) => e.api(u).post(`${V}/unidades`, { calleId: c.id, interior: '8', ...d });
    for (const [u, d, estado] of [['caja.norte', {}, 400], ['admin.demo', {}, 400], ['caja.norte', { sinEdificio: true }, 403], ['super.norte', { sinEdificio: true }, 403], ['admin.demo', { sinEdificio: true, edificio: 'A' }, 400], ['admin.demo', { sinEdificio: true, edificioId: ed.body.id }, 400], ['caja.norte', { sinEdificio: false }, 400]] as const) {
      expect([u, d, (await agregar(d, u)).status]).toEqual([u, d, estado]);
    }
    const nueva = await agregar({ sinEdificio: true }, 'admin.demo');
    expect([nueva.status, nueva.body.clave]).toEqual([201, 'PRIVADAOLI-8']);
    const otra = await agregar({ sinEdificio: true }, 'admin.demo');
    expect([otra.status, otra.body.detalles.existente.id]).toEqual([409, nueva.body.id]);
    expect((await caja().get(`${V}/calles/${c.id}/unidades`)).body.map((x: { interior: string }) => x.interior)).toEqual(['7', '8']);
  });

  it('AC-28: cajero y supervisor, 403 en todo; de otra privada, 404', async () => {
    const o = await colonia('Las Lomas');
    const a = await edificio(calleUno, 'Torre X');
    const u = await casa(calleUno, a, '1');
    const cuerpoMover = { movimientos: [mov(r('calle', calleUno), r('colonia', o))], huella: '0'.repeat(64) };
    const cuerpoPrevia = { movimientos: cuerpoMover.movimientos };
    const rutas: [string, string, object][] = [
      ['post', 'colonias', { nombre: 'X' }], ['patch', `colonias/${o}`, { nombre: 'X' }], ['post', `colonias/${o}/baja`, {}], ['post', `calles/${calleUno}/edificios`, { nombre: 'X' }], ['patch', `edificios/${a}`, { nombre: 'X' }], ['post', `edificios/${a}/baja`, {}],
      ['patch', `unidades/${u}`, { interior: '2' }], ['post', `unidades/${u}/baja`, {}], ['post', 'unidades/baja-vacias', { unidadIds: [u] }], ['post', 'domicilios/mover/vista-previa', cuerpoPrevia], ['post', 'domicilios/mover', cuerpoMover],
    ];
    const antes = await foto();
    const pedir = (quien: string, m: string, ruta: string, d: object) => (m === 'post' ? e.api(quien).post(`${V}/${ruta}`, d) : e.api(quien).patch(`${V}/${ruta}`, d));
    for (const quien of ['caja.norte', 'super.norte']) for (const [m, ruta, d] of rutas) expect([quien, ruta, (await pedir(quien, m, ruta, d)).status]).toEqual([quien, ruta, 403]);
    await admin().put(`${V}/sesion/privada`, { privadaId: e.ids.privadas.sur });
    for (const [m, ruta, d] of rutas.slice(1)) expect([ruta, (await pedir('admin.demo', m, ruta, d)).status]).toEqual([ruta, 404]);
    await admin().put(`${V}/sesion/privada`, { privadaId: norte });
    expect(await foto()).toEqual(antes);
  });

  it('renombrar un edificio rehace la clave y la búsqueda de sus casas; si una choca, 409 con la lista y nada cambia', async () => {
    const [a, b] = [await edificio(calleUno, 'Torre X'), await edificio(calleUno, '1-2')];
    const u = await casa(calleUno, a, '3');
    const otra = await casa(calleUno, b, '3');
    const cambio = await admin().patch(`${V}/edificios/${a}`, { nombre: 'Magnolia' });
    expect([cambio.status, cambio.body]).toEqual([200, { id: a, nombre: 'Magnolia', dentroFraccionamiento: null }]);
    expect(await filas('SELECT id, clave, edificio FROM unidades WHERE id = $1', [u])).toEqual([{ id: u, clave: 'UNO-MAGNOLIA-3', edificio: 'Magnolia' }]);
    expect((await caja().get(`${V}/busqueda?q=magnolia%203`)).body.resultados.map((x: { id: string }) => x.id)).toEqual([u]);
    expect((await admin().patch(`${V}/edificios/${a}`, { nombre: 'torre 1-2' })).body.codigo).toBe('EDIFICIO_DUPLICADO');
    // Una casa suelta «2-3» y el 3 del edificio «2» darían la misma clave.
    const suelta = await casa(calleUno, null, '2-3');
    const antes = await foto();
    const choca = await admin().patch(`${V}/edificios/${a}`, { nombre: '2' });
    expect([choca.status, choca.body.codigo, choca.body.detalles.conflictos]).toEqual([409, 'UNIDADES_EN_CONFLICTO', [{ unidadId: u, clave: 'UNO-MAGNOLIA-3', claveDestino: 'UNO-2-3', existente: { id: suelta, clave: 'UNO-2-3' } }]]);
    expect(await foto()).toEqual(antes);
    expect((await admin().patch(`${V}/edificios/${b}`, { dentroFraccionamiento: false })).body.dentroFraccionamiento).toBe(false);
    expect((await admin().patch(`${V}/edificios/${b}`, { dentroFraccionamiento: null })).body.dentroFraccionamiento).toBeNull();
    expect(await filas('SELECT clave FROM unidades WHERE id = $1', [otra])).toEqual([{ clave: 'UNO-1-2-3' }]);
    // Cambiar de padre no va por aquí.
    expect((await admin().patch(`${V}/edificios/${a}`, { calleId: calleUno })).status).toBe(400);
    expect((await admin().patch(`${V}/calles/${calleUno}`, { coloniaId: calleUno })).status).toBe(400);
  });

  describe('dar de baja', () => {
    it('AC-19: con residentes, 409 y nada cambia; con vacías pide confirmar y bajan juntas, en los cuatro niveles', async () => {
      const o = await colonia('Las Lomas');
      const c = await calle('Calle Dos', 'DOS', o);
      const a = await edificio(c, 'Torre A');
      const [u, v] = [await casa(c, a, '1'), await casa(c, null, '2')];
      const t = await vecino(u);
      const antes = await foto();
      for (const ruta of [`colonias/${o}`, `calles/${c}`, `edificios/${a}`, `unidades/${u}`]) {
        const x = await admin().post(`${V}/${ruta}/baja`, ruta.startsWith('unidades') ? {} : { incluirVacios: true });
        expect([ruta, x.status, x.body.codigo, x.body.detalles]).toEqual([ruta, 409, 'DOMICILIO_CON_RESIDENTES', { domicilios: 1, residentes: 1, tags: 0, altasEnEspera: 0, casas: [{ unidadId: u, clave: 'DOS-A-1', residentes: 1, tags: 0, altasEnEspera: 0 }] }]);
      }
      // La pantalla Calles de hoy no manda `incluirVacios` y recibe lo de siempre.
      const comoHoy = await admin().post(`${V}/calles/${c}/baja`);
      expect([comoHoy.status, comoHoy.body.codigo, comoHoy.body.detalles]).toEqual([409, 'CALLE_CON_UNIDADES', { unidades: 2 }]);
      expect(await foto()).toEqual(antes);
      await db.query('UPDATE titulares SET unidad_id = $2 WHERE id = $1', [t, casaMaria]);
      for (const [ruta, detalles] of [[`edificios/${a}`, { calles: 0, edificios: 0, domicilios: 1 }], [`calles/${c}`, { calles: 0, edificios: 1, domicilios: 2 }], [`colonias/${o}`, { calles: 1, edificios: 1, domicilios: 2 }]] as const) {
        const x = await admin().post(`${V}/${ruta}/baja`, { incluirVacios: false });
        expect([ruta, x.status, x.body.codigo, x.body.detalles]).toEqual([ruta, 409, 'DOMICILIO_CON_VACIOS', detalles]);
      }
      const x = await admin().post(`${V}/colonias/${o}/baja`, { incluirVacios: true });
      expect([x.status, x.body]).toEqual([200, { id: o, calles: 1, edificios: 1, domicilios: 2 }]);
      expect(await filas('SELECT id FROM unidades WHERE id = ANY ($1::uuid[]) AND estado = $2', [[u, v], 'baja'])).toHaveLength(2);
      expect((await filas("SELECT entidad, count(*)::int AS n FROM bitacora WHERE accion = 'baja' GROUP BY 1 ORDER BY 1"))).toEqual([{ entidad: 'calle', n: 1 }, { entidad: 'colonia', n: 1 }, { entidad: 'edificio', n: 1 }, { entidad: 'unidad', n: 2 }]);
      expect((await admin().post(`${V}/colonias/${o}/baja`, {})).status).toBe(404);
      expect((await admin().post(`${V}/unidades/${u}/baja`)).status).toBe(404);
      // Vacío de verdad: sin preguntar.
      const e2 = await edificio(calleUno, 'Torre Vacía');
      expect((await admin().post(`${V}/edificios/${e2}/baja`)).status).toBe(200);
    });

    it('un TAG sin cancelar o un alta en espera también la ocupan; vencida ya no', async () => {
      const a = await edificio(calleUno, 'Torre X');
      const [u, v] = [await casa(calleUno, a, '1'), await casa(calleUno, a, '2')];
      const t = await vecino(u);
      await db.query("UPDATE titulares SET estado = 'baja' WHERE id = $1", [t]);
      await db.query("INSERT INTO tags (empresa_id, privada_id, numero, titular_id, estado_admin) SELECT empresa_id, privada_id, '20000099', id, 'activo' FROM titulares WHERE id = $1", [t]);
      const alta = '5f0c1f2e-0000-4000-8000-000000000001';
      await db.query("INSERT INTO altas_en_espera (id, empresa_id, privada_id, creado_por, tipo, unidad_id, expira_en) SELECT $1, empresa_id, privada_id, $3, 'residente', id, now() + interval '1 hour' FROM unidades WHERE id = $2", [alta, v, e.ids.usuarios['caja.norte']]);
      const x = await admin().post(`${V}/unidades/baja-vacias`, { unidadIds: [u, v] });
      expect([x.status, x.body.detalles]).toMatchObject([409, { domicilios: 2, residentes: 0, tags: 1, altasEnEspera: 1 }]);
      await db.query("UPDATE tags SET estado_admin = 'cancelado' WHERE numero = '20000099'");
      await db.query("UPDATE altas_en_espera SET creado_en = now() - interval '2 hours', expira_en = now() - interval '1 hour' WHERE id = $1", [alta]);
      expect((await admin().post(`${V}/unidades/baja-vacias`, { unidadIds: [u, v] })).body).toEqual({ bajas: 2 });
    });

    it('AC-28b: en grupo, todo o nada y repetible', async () => {
      const a = await edificio(calleUno, 'Torre X');
      const ids = [await casa(calleUno, a, '1'), await casa(calleUno, a, '2')];
      const antes = await foto();
      const con = await admin().post(`${V}/unidades/baja-vacias`, { unidadIds: [...ids, casaMaria] });
      expect([con.status, con.body.codigo, con.body.detalles.casas.map((x: { unidadId: string }) => x.unidadId)]).toEqual([409, 'DOMICILIO_CON_RESIDENTES', [casaMaria]]);
      expect((await admin().post(`${V}/unidades/baja-vacias`, { unidadIds: [...ids, calleUno] })).status).toBe(404);
      for (const unidadIds of [[], Array(1001).fill(ids[0]), ['x']]) expect((await admin().post(`${V}/unidades/baja-vacias`, { unidadIds })).status).toBe(400);
      expect(await foto()).toEqual(antes);
      expect((await admin().post(`${V}/unidades/baja-vacias`, { unidadIds: ids })).body).toEqual({ bajas: 2 });
      const despues = await foto();
      const otra = await admin().post(`${V}/unidades/baja-vacias`, { unidadIds: ids });
      expect([otra.status, otra.body, await foto()]).toEqual([200, { bajas: 0 }, despues]);
    });

    it('decisión 3: la casa reactivada regresa con la deuda y la suspensión que tenía', async () => {
      const a = await edificio(calleUno, 'Torre X');
      const u = await casa(calleUno, a, '1');
      await db.query("UPDATE unidades SET pagado_hasta = '2026-03-01', suspendida_desde = '2026-05-01', reanudada_periodo = '2026-02-01' WHERE id = $1", [u]);
      const dinero = () => filas('SELECT id, estado, pagado_hasta::text AS p, suspendida_desde::text AS s, reanudada_periodo::text AS r FROM unidades WHERE id = $1', [u]);
      await ok(admin().post(`${V}/unidades/${u}/baja`));
      const otra = await caja().post(`${V}/unidades`, { calleId: calleUno, edificioId: a, interior: '01' });
      expect([otra.status, otra.body.id]).toEqual([201, u]);
      expect(await dinero()).toEqual([{ id: u, estado: 'activa', p: '2026-03-01', s: '2026-05-01', r: '2026-02-01' }]);
    });

    it('nadie se registra ni se cambia a una casa en baja: el alta y la edición dan 404', async () => {
      const a = await edificio(calleUno, 'Torre X');
      const u = await casa(calleUno, a, '1');
      await ok(admin().post(`${V}/unidades/${u}/baja`));
      const alta = { titular: { tipo: 'residente', nombre: 'Persona Nueva', celular: '8711234567', unidadId: u, tenencia: 'propietario' }, vehiculos: [{ marcaModelo: 'Auto Demo', placas: 'AAA1234' }], tags: [] };
      const cobrar = (llave: string) => caja().post(`${V}/tickets`, { alta: { ...alta, tags: [{ numero: '10000440' }] }, renglones: [{ tagIndiceAlta: 0, esquema: 'mensual', meses: 1 }], extras: { nuevoTag: 1 }, metodo: 'efectivo', totalEsperadoCentavos: 29000 }).set('Idempotency-Key', llave);
      const enBaja = await cobrar('en-baja');
      expect([enBaja.status, enBaja.body.codigo]).toEqual([404, 'NO_ENCONTRADO']);
      expect((await e.api('super.norte').patch(`${V}/titulares/${e.ids.titulares.maria}`, { unidadId: u })).status).toBe(404);
      expect((await admin().patch(`${V}/unidades/${u}`, { interior: '2' })).status).toBe(404);
      expect((await filas('SELECT unidad_id FROM titulares WHERE id = $1', [e.ids.titulares.maria]))[0].unidad_id).toBe(casaMaria);
      // Lo mismo, con la casa otra vez activa, entra: el 404 era por la casa.
      await ok(caja().post(`${V}/unidades`, { calleId: calleUno, edificioId: a, interior: '1' }));
      const entra = await cobrar('activa');
      expect([entra.status, entra.body.codigo]).toEqual([201, undefined]);
    });

    it('AC-19 y AC-28b: alguien se cambia a la casa mientras se da de baja, en los dos órdenes', async () => {
      const a = await edificio(calleUno, 'Torre X');
      const [u, v] = [await casa(calleUno, a, '1'), await casa(calleUno, a, '2')];
      const mudar = (id: string) => e.api('super.norte').patch(`${V}/titulares/${e.ids.titulares.maria}`, { unidadId: id }).then((x) => x);
      // La mudanza va primero: la baja espera, la cuenta y no pasa.
      await enOtra(async (tx) => {
        await tx.query('BEGIN');
        await tx.query('SELECT 1 FROM unidades WHERE id = $1 FOR SHARE', [u]);
        await tx.query('UPDATE titulares SET unidad_id = $2 WHERE id = $1', [e.ids.titulares.maria, u]);
        const baja = admin().post(`${V}/unidades/baja-vacias`, { unidadIds: [u] }).then((x) => x);
        await esperarBloqueo(db);
        await tx.query('COMMIT');
        const x = await baja;
        expect([x.status, x.body.codigo]).toEqual([409, 'DOMICILIO_CON_RESIDENTES']);
      });
      // La baja va primero: la mudanza espera y ya no encuentra la casa.
      await enOtra(async (tx) => {
        await tx.query('BEGIN');
        await tx.query("UPDATE unidades SET estado = 'baja' WHERE id = $1", [v]);
        const mudanza = mudar(v);
        await esperarBloqueo(db);
        await tx.query('COMMIT');
        expect((await mudanza).status).toBe(404);
      });
      // Y por la API, sin acomodar el orden.
      const w = await casa(calleUno, a, '3');
      const [baja, mudanza] = await Promise.all([admin().post(`${V}/unidades/baja-vacias`, { unidadIds: [w] }).then((x) => x), mudar(w)]);
      expect([[200, 404], [409, 200]]).toContainEqual([baja.status, mudanza.status]);
    });
  });

  describe('mover', () => {
    it('AC-21 y AC-23: una calle a otra colonia cambia solo su colonia; la vista previa no escribe', async () => {
      const [o, p] = [await colonia('Las Lomas'), await colonia('Los Pinos')];
      await mover({ movimientos: [mov(r('calle', calleUno), r('colonia', o))] });
      const antes = await foto('unidades', 'edificios', 'titulares', 'tags', 'tickets');
      const d = { movimientos: [mov(r('calle', calleUno), r('colonia', p))] };
      const todo = await foto();
      const v = await previa(d);
      expect(await foto()).toEqual(todo);
      expect(v).toEqual({
        domicilios: 2, residentes: 3, coincidencias: [], repetidos: [], dentroDistinto: [], sinDestino: [], listo: true, huella: expect.stringMatching(/^[0-9a-f]{64}$/),
        movimientos: [{ origen: { nivel: 'calle', id: calleUno, nombre: 'Calle Uno' }, destino: { nivel: 'colonia', id: p, nombre: 'Los Pinos' }, domicilios: 2, residentes: 3,
          filas: [{ nivel: 'calle', id: calleUno, nombre: 'Calle Uno', antes: 'Las Lomas', despues: 'Los Pinos', domicilios: 2, residentes: 3, seJuntaCon: null }] }],
      });
      const x = await aplicar(d, v.huella);
      expect([x.status, x.body]).toEqual([200, { domicilios: 2, residentes: 3, dadosDeBaja: [] }]);
      expect(await foto('unidades', 'edificios', 'titulares', 'tags', 'tickets')).toEqual(antes);
      expect((await filas('SELECT colonia_id FROM calles WHERE id = $1', [calleUno]))[0].colonia_id).toBe(p);
      // Repetir la misma petición: ya está ahí.
      expect((await aplicar(d, v.huella)).status).toBe(400);
    });

    it('AC-22: un edificio a otra calle conserva ids, pagos, tickets y TAGs; cambian sus claves y la búsqueda', async () => {
      const { maria } = e.ids.titulares;
      const [{ edificio_id: ed }] = await filas('SELECT edificio_id FROM unidades WHERE id = $1', [casaMaria]);
      const ticket = await caja().post(`${V}/tickets`, await conDesde(caja(), { titularId: maria, metodo: 'efectivo', totalEsperadoCentavos: 9000, renglones: [{ tagId: e.ids.tags['norte:10000001'], esquema: 'mensual', meses: 1 }] })).set('Idempotency-Key', 'mover-1');
      expect([ticket.status, ticket.body.codigo]).toEqual([201, undefined]);
      const c = await calle('Paseo Nuevo', 'PAS');
      // Una casa en baja del edificio también lo sigue.
      const vieja = await casa(calleUno, ed, '900');
      await ok(admin().post(`${V}/unidades/${vieja}/baja`));
      const antes = await foto('titulares', 'tags', 'tickets', 'ticket_renglones');
      const dinero = await filas('SELECT id, edificio_id, interior, estado, pagado_hasta, suspendida_desde FROM unidades ORDER BY id');
      const x = await mover({ movimientos: [mov(r('edificio', ed), r('calle', c))] });
      expect(x).toEqual({ domicilios: 1, residentes: 1, dadosDeBaja: [] });
      expect(await foto('titulares', 'tags', 'tickets', 'ticket_renglones')).toEqual(antes);
      expect(await filas('SELECT id, edificio_id, interior, estado, pagado_hasta, suspendida_desde FROM unidades ORDER BY id')).toEqual(dinero);
      expect(await filas('SELECT id, calle_id, clave FROM unidades WHERE edificio_id = $1 ORDER BY clave', [ed])).toEqual([{ id: casaMaria, calle_id: c, clave: 'PAS-A-101' }, { id: vieja, calle_id: c, clave: 'PAS-A-900' }]);
      const buscar = async (q: string) => (await caja().get(`${V}/busqueda?q=${encodeURIComponent(q)}`)).body.resultados.map((y: { id: string }) => y.id);
      expect(await buscar('paseo nuevo a 101')).toEqual([casaMaria, maria]);
      expect(await buscar('calle uno a 101')).toEqual([]);
      expect((await caja().get(`${V}/tickets/${ticket.body.id}/pdf`)).status).toBe(200);
      expect(await filas("SELECT entidad, accion FROM bitacora WHERE accion = 'mover' OR (entidad = 'unidad' AND accion = 'editar') ORDER BY entidad")).toEqual([{ entidad: 'edificio', accion: 'mover' }, { entidad: 'unidad', accion: 'editar' }, { entidad: 'unidad', accion: 'editar' }]);
    });

    it('AC-24 y AC-25: juntar pide confirmar calle y edificio; un departamento en los dos lados detiene todo hasta dar de baja el vacío', async () => {
      const [o, p] = [await colonia('Las Lomas'), await colonia('Los Pinos')];
      const [c1, c2] = [await calle('Calle Doble', 'DB1', o), await calle('calle doble', 'DB2', p)];
      const [a1, a2] = [await edificio(c1, 'Torre A', true), await edificio(c2, 'A', false)];
      const b1 = await edificio(c1, 'Torre B', true);
      const [ocupada, sola, suelta, vacia] = [await casa(c1, a1, '101'), await casa(c1, b1, '1'), await casa(c1, null, '7'), await casa(c2, a2, '101')];
      await vecino(ocupada);
      const d = { movimientos: [mov(r('calle', c1), r('colonia', p))] };
      const juntar = [{ origenId: c1, destinoId: c2 }];
      const v1 = await previa(d);
      expect([v1.listo, v1.coincidencias]).toEqual([false, [{ nivel: 'calle', origen: { id: c1, nombre: 'Calle Doble', padre: 'Las Lomas', domicilios: 3, residentes: 1 }, destino: { id: c2, nombre: 'calle doble', padre: 'Los Pinos', domicilios: 1, residentes: 0 } }]]);
      const todo = await foto();
      const sin = await aplicar(d, v1.huella);
      expect([sin.status, sin.body.codigo, sin.body.detalles.coincidencias]).toEqual([409, 'MISMO_NOMBRE_SIN_CONFIRMAR', v1.coincidencias]);
      const v2 = await previa({ ...d, juntar });
      expect(v2.coincidencias.map((x) => [x.nivel, x.origen.id, x.destino.id])).toEqual([['edificio', a1, a2]]);
      const completo = { ...d, juntar: [...juntar, { origenId: a1, destinoId: a2 }] };
      const v3 = await previa(completo);
      expect(v3.repetidos).toEqual([{ mismoDomicilio: true, clave: 'DB2-A-101',
        origen: { unidadId: ocupada, clave: 'DB1-A-101', domicilio: 'Torre A, Calle Doble', interior: '101', residentes: 1, ocupada: true }, destino: { unidadId: vacia, clave: 'DB2-A-101', domicilio: 'A, calle doble', interior: '101', residentes: 0, ocupada: false } }]);
      expect(v3.dentroDistinto).toEqual([{ edificioId: a2, nombre: 'A', origen: true, queda: false }]);
      const rep = await aplicar(completo, v3.huella);
      expect([rep.status, rep.body.codigo, rep.body.detalles.repetidos]).toEqual([409, 'DOMICILIOS_REPETIDOS', v3.repetidos]);
      expect(await foto()).toEqual(todo);
      // Con los dos ocupados, igual.
      const t = await vecino(vacia, 'Otro Vecino');
      expect((await previa(completo)).repetidos).toMatchObject([{ destino: { residentes: 1, ocupada: true } }]);
      await db.query('DELETE FROM titulares WHERE id = $1', [t]);
      await ok(admin().post(`${V}/unidades/baja-vacias`, { unidadIds: [vacia] }));
      const x = await mover(completo);
      expect(x).toEqual({ domicilios: 3, residentes: 1, dadosDeBaja: [{ nivel: 'edificio', id: a1, nombre: 'Torre A' }, { nivel: 'calle', id: c1, nombre: 'Calle Doble' }] });
      expect(await filas("SELECT id, calle_id, edificio_id, clave FROM unidades WHERE calle_id = $1 AND estado = 'activa' ORDER BY clave", [c2])).toEqual([
        { id: suelta, calle_id: c2, edificio_id: null, clave: 'DB2-7' }, { id: ocupada, calle_id: c2, edificio_id: a2, clave: 'DB2-A-101' }, { id: sola, calle_id: c2, edificio_id: b1, clave: 'DB2-B-1' },
      ]);
    });

    it('AC-26: baja de una colonia con tres calles a dos destinos; si falta una, nada cambia', async () => {
      const [o, p, q] = [await colonia('Las Lomas'), await colonia('Los Pinos'), await colonia('El Lago')];
      const cs = [await calle('Calle A', 'CA', o), await calle('Calle B', 'CB', o), await calle('Calle C', 'CC', o)];
      const u = await casa(cs[2], await edificio(cs[2], 'Torre A'), '1');
      await vecino(u);
      const darDeBaja = r('colonia', o);
      const dos = { movimientos: [mov(r('calle', cs[0]), r('colonia', p)), mov(r('calle', cs[1]), r('colonia', q))], darDeBaja };
      const v = await previa(dos);
      expect([v.listo, v.sinDestino]).toEqual([false, [{ nivel: 'calle', id: cs[2], nombre: 'Calle C', domicilios: 1, residentes: 1 }]]);
      const antes = await foto();
      const falta = await aplicar(dos, v.huella);
      expect([falta.status, falta.body.codigo, falta.body.detalles]).toEqual([409, 'DOMICILIOS_SIN_DESTINO', { sinDestino: v.sinDestino }]);
      expect(await foto()).toEqual(antes);
      expect(await mover({ movimientos: [...dos.movimientos, mov(r('calle', cs[2]), r('colonia', p))], darDeBaja })).toEqual({ domicilios: 1, residentes: 1, dadosDeBaja: [{ nivel: 'colonia', id: o, nombre: 'Las Lomas' }] });
      expect((await caja().get(`${V}/colonias`)).body.map((x: { nombre: string; calles: number; unidades: number; residentes: number }) => [x.nombre, x.calles, x.unidades, x.residentes])).toEqual([['El Lago', 1, 0, 0], ['Los Pinos', 2, 1, 1]]);
    });

    it('baja de calle y de edificio con destino del mismo nivel; peticiones sin sentido, 400', async () => {
      const c = await calle('Calle Dos', 'DOS');
      const [a, b] = [await edificio(c, 'Torre A'), await edificio(c, 'Torre B')];
      const u = await casa(c, a, '1');
      expect(await mover({ movimientos: [mov(r('edificio', a), r('edificio', b))], darDeBaja: r('edificio', a) })).toEqual({ domicilios: 1, residentes: 0, dadosDeBaja: [{ nivel: 'edificio', id: a, nombre: 'Torre A' }] });
      const v = await previa({ movimientos: [mov(r('calle', c), r('calle', calleUno))], darDeBaja: r('calle', c), juntar: [] });
      expect(v.coincidencias.map((x) => x.origen.id)).toEqual([b]); // F1 ya tiene un edificio B
      await ok(admin().patch(`${V}/edificios/${b}`, { nombre: 'Torre Z' }));
      expect((await mover({ movimientos: [mov(r('calle', c), r('calle', calleUno))], darDeBaja: r('calle', c) })).dadosDeBaja).toEqual([{ nivel: 'calle', id: c, nombre: 'Calle Dos' }]);
      expect(await filas('SELECT clave FROM unidades WHERE id = $1', [u])).toEqual([{ clave: 'UNO-Z-1' }]);
      const x = await calle('Calle Tres', 'TRE');
      for (const d of [
        { movimientos: [] }, {}, { movimientos: [mov(r('calle', x), r('calle', x))] }, { movimientos: [mov(r('edificio', b), r('colonia', x))] }, { movimientos: [mov(r('unidad', u), r('calle', x))] }, { movimientos: [mov(r('edificio', b), r('calle', calleUno))] },
        { movimientos: [{ origen: r('calle', x) }] }, { movimientos: [{ destino: r('calle', x) }] }, { movimientos: [null] }, { movimientos: ['x'] }, { movimientos: [[]] }, { movimientos: null }, { movimientos: [{ origen: null, destino: null }] },
        { movimientos: [{ origen: 'x', destino: 3 }] }, { movimientos: [{ origen: [r('calle', x)], destino: r('calle', calleUno) }] }, { movimientos: [mov(r('calle', x), r('calle', calleUno))], juntar: [null] }, { movimientos: [mov(r('calle', x), r('calle', calleUno))], darDeBaja: 'x' },
      ]) expect([d, (await admin().post(`${V}/domicilios/mover/vista-previa`, d)).status]).toEqual([d, 400]);
      expect((await admin().post(`${V}/domicilios/mover`, { movimientos: [mov(r('edificio', b), r('calle', x))] })).status).toBe(400); // sin huella
      expect((await admin().post(`${V}/domicilios/mover/vista-previa`, { movimientos: [mov(r('calle', c), r('calle', x))] })).status).toBe(404); // origen en baja
    });

    it('dar de baja lo mismo que se mueve hacia arriba dejaría a su gente en algo que ya no existe: 400 y nada cambia', async () => {
      const [o, p] = [await colonia('Las Lomas'), await colonia('Los Pinos')];
      const [c, c2] = [await calle('Calle Dos', 'DOS', o), await calle('Calle Tres', 'TRE')];
      const a = await edificio(c, 'Torre A');
      await vecino(await casa(c, a, '1'));
      const antes = await foto();
      for (const d of [{ movimientos: [mov(r('edificio', a), r('calle', c2))], darDeBaja: r('edificio', a) }, { movimientos: [mov(r('calle', c), r('colonia', p))], darDeBaja: r('calle', c) }]) {
        const { huella } = await previa({ movimientos: d.movimientos });
        for (const x of [await admin().post(`${V}/domicilios/mover/vista-previa`, d), await aplicar(d, huella)]) {
          expect([d.darDeBaja.nivel, x.status, x.body.codigo, x.body.campos]).toEqual([d.darDeBaja.nivel, 400, 'VALIDACION', [{ campo: 'darDeBaja.id', codigo: 'invalido', mensaje: 'No se puede dar de baja lo mismo que se mueve.' }]]);
        }
      }
      expect(await foto()).toEqual(antes);
    });

    it('juntar no cambia la fecha de las casas en baja: al agregar una que estaba en baja en los dos lados, regresa la última que se dio de baja', async () => {
      const [a, b] = [await edificio(calleUno, 'Torre X'), await edificio(calleUno, 'Torre Y')];
      const [vieja, ultima] = [await casa(calleUno, a, '1'), await casa(calleUno, b, '1')];
      await ok(admin().post(`${V}/unidades/baja-vacias`, { unidadIds: [vieja, ultima] }));
      await db.query("UPDATE unidades SET actualizado_en = '2026-01-01', pagado_hasta = '2025-01-01' WHERE id = $1", [vieja]);
      await db.query("UPDATE unidades SET actualizado_en = '2026-02-01', pagado_hasta = '2026-01-01' WHERE id = $1", [ultima]);
      const viva = await casa(calleUno, a, '2');
      const [{ en }] = await filas('SELECT actualizado_en::text AS en FROM unidades WHERE id = $1', [viva]);
      await mover({ movimientos: [mov(r('edificio', a), r('edificio', b))] });
      const fechas = await filas('SELECT id, clave, actualizado_en::text AS en FROM unidades WHERE id = ANY ($1::uuid[]) ORDER BY actualizado_en', [[vieja, ultima, viva]]);
      expect(fechas.map((x) => [x.id, x.clave, x.en.slice(0, 7)])).toEqual([[vieja, 'UNO-Y-1', '2026-01'], [ultima, 'UNO-Y-1', '2026-02'], [viva, 'UNO-Y-2', expect.any(String)]]);
      expect(fechas[2].en).not.toBe(en);
      expect((await ok(admin().post(`${V}/unidades`, { calleId: calleUno, edificioId: b, interior: '1' }))).id).toBe(ultima);
    });

    it('dos edificios intercambian claves en el mismo envío', async () => {
      const [c, d2] = [await calle('Calle Dos', 'DOS'), await calle('Calle Tres', 'TRE')];
      const [a, b] = [await edificio(c, 'T1'), await edificio(d2, 'T1')];
      const [u, w] = [await casa(c, a, '1'), await casa(d2, b, '1')];
      await mover({ movimientos: [mov(r('edificio', b), r('calle', calleUno)), mov(r('edificio', a), r('calle', d2))] });
      expect(await filas('SELECT id, clave FROM unidades WHERE id = ANY ($1::uuid[]) ORDER BY clave', [[u, w]])).toEqual([{ id: u, clave: 'TRE-T1-1' }, { id: w, clave: 'UNO-T1-1' }]);
    });
  });

  describe('AC-27: a la vez', () => {
    it('un alta entre la vista previa y la aplicación, antes o durante: 409 DOMICILIOS_CAMBIARON con la vista nueva', async () => {
      const c = await calle('Calle Dos', 'DOS');
      const a = await edificio(calleUno, 'Torre X');
      const [u, w] = [await casa(calleUno, a, '1'), await casa(calleUno, a, '2')];
      const d = { movimientos: [mov(r('edificio', a), r('calle', c))] };
      const v = await previa(d);
      await vecino(u);
      const x = await aplicar(d, v.huella);
      expect([x.status, x.body.codigo, x.body.detalles.vistaPrevia.residentes]).toEqual([409, 'DOMICILIOS_CAMBIARON', 1]);
      const v2 = await previa(d);
      await enOtra(async (tx) => {
        await tx.query('BEGIN');
        await tx.query('SELECT 1 FROM unidades WHERE id = $1 FOR SHARE', [w]); // lo que toma quien asigna la casa
        await tx.query('UPDATE titulares SET unidad_id = $2 WHERE id = $1', [e.ids.titulares.maria, w]);
        const p = aplicar(d, v2.huella).then((y) => y);
        await esperarBloqueo(db);
        await tx.query('COMMIT');
        const y = await p;
        expect([y.status, y.body.codigo, y.body.detalles.vistaPrevia.residentes]).toEqual([409, 'DOMICILIOS_CAMBIARON', 2]);
      });
      // Un cambio en otra calle no estorba.
      const v3 = await previa(d);
      await vecino((await filas("SELECT id FROM unidades WHERE clave = 'UNO-B-204'"))[0].id);
      expect((await aplicar(d, v3.huella)).status).toBe(200);
    });

    it('dos administradores: movimientos cruzados y el mismo dos veces; uno pasa y el otro recibe 409', async () => {
      for (let i = 0; i < 4; i++) {
        const [c, d2] = [await calle(`Cruzada ${i}`, `CR${i}`), await calle(`Otra ${i}`, `OT${i}`)];
        const [a, b] = [await edificio(c, 'T1'), await edificio(d2, 'T2')];
        await casa(c, a, '1');
        await casa(d2, b, '1');
        const ida = { movimientos: [mov(r('calle', c), r('calle', d2))] };
        const vuelta = { movimientos: [mov(r('calle', d2), r('calle', c))] };
        const [h1, h2] = [(await previa(ida)).huella, (await previa(vuelta)).huella];
        const x = await Promise.all([aplicar(ida, h1).then((y) => y), aplicar(vuelta, h2).then((y) => y)]);
        expect(x.map((y) => y.status).sort()).toEqual([200, 404]); // el origen de uno quedó en baja con el otro
        const e1 = { movimientos: [mov(r('edificio', a), r('calle', calleUno))], juntar: [] };
        await ok(admin().patch(`${V}/edificios/${a}`, { nombre: `Torre ${i}x` }));
        const h = (await previa(e1)).huella;
        const y = await Promise.all([aplicar(e1, h).then((z) => z), aplicar(e1, h).then((z) => z)]);
        expect(y.map((z) => z.status).sort()).toEqual([200, 400]); // «Ya está en esa calle»
      }
    });

    it('contra un cobro por casa que ya tiene la casa: el movimiento espera, los dos terminan y el pago queda', async () => {
      await db.query("UPDATE privadas SET modalidad_cobro = 'por_unidad' WHERE id = $1", [norte]);
      const { maria } = e.ids.titulares;
      const [{ edificio_id: ed }] = await filas('SELECT edificio_id FROM unidades WHERE id = $1', [casaMaria]);
      const c = await calle('Calle Dos', 'DOS');
      const d = { movimientos: [mov(r('edificio', ed), r('calle', c))] };
      const v = await previa(d);
      await enOtra(async (tx) => {
        // Lo que toma el cobro: privada, titular, casa y sus TAGs.
        await tx.query('BEGIN');
        await tx.query('SELECT 1 FROM privadas WHERE id = $1 FOR SHARE', [norte]);
        await tx.query('SELECT 1 FROM titulares WHERE id = $1 FOR SHARE', [maria]);
        await tx.query('SELECT 1 FROM unidades WHERE id = $1 FOR NO KEY UPDATE', [casaMaria]);
        const p = aplicar(d, v.huella).then((x) => x);
        await esperarBloqueo(db);
        await tx.query('SELECT 1 FROM tags WHERE titular_id = $1 ORDER BY id FOR UPDATE', [maria]);
        await tx.query("UPDATE unidades SET pagado_hasta = '2027-05-01' WHERE id = $1", [casaMaria]);
        await tx.query('COMMIT');
        expect((await p).status).toBe(200);
      });
      expect(await filas('SELECT clave, pagado_hasta::text AS p FROM unidades WHERE id = $1', [casaMaria])).toEqual([{ clave: 'DOS-A-101', p: '2027-05-01' }]);
    });

    it('cobros, altas de casa, mudanzas y movimientos por la API en ráfaga: sin 500', async () => {
      const [{ edificio_id: ed }] = await filas('SELECT edificio_id FROM unidades WHERE id = $1', [casaMaria]);
      const c = await calle('Calle Dos', 'DOS');
      let [aqui, alla] = [calleUno, c];
      const vistos: Record<string, number> = {};
      for (let i = 0; i < 6; i++) {
        const d = { movimientos: [mov(r('edificio', ed), r('calle', alla))] };
        const { huella } = await previa(d);
        const borrador = await conDesde(caja(), { titularId: e.ids.titulares.maria, metodo: 'efectivo', totalEsperadoCentavos: 9000, renglones: [{ tagId: e.ids.tags['norte:10000001'], esquema: 'mensual', meses: 1 }] });
        const [m, cobro, alta, transfiere] = await Promise.all([
          aplicar(d, huella).then((x) => x),
          caja().post(`${V}/tickets`, borrador).set('Idempotency-Key', `rafaga-${i}`).then((x) => x),
          e.api('super.norte').post(`${V}/unidades`, { calleId: calleUno, edificio: 'Torre R', interior: String(i + 1) }).then((x) => x),
          admin().patch(`${V}/calles/${c}`, { nombre: `Calle Dos ${i}` }).then((x) => x),
        ]);
        for (const [k, x] of Object.entries({ mover: m, cobro, alta, editar: transfiere })) vistos[`${k} ${x.status}`] = (vistos[`${k} ${x.status}`] ?? 0) + 1;
        if (m.status === 200) [aqui, alla] = [alla, aqui];
      }
      // Renombrar la calle destino cambia lo que se vio: el movimiento puede dar 409, nunca otra cosa.
      expect((vistos['mover 200'] ?? 0) + (vistos['mover 409'] ?? 0)).toBe(6);
      expect(vistos).toMatchObject({ 'cobro 201': 6, 'alta 201': 6, 'editar 200': 6 });
    });

    it('con una importación a la mitad, que toma las calles en el orden del archivo: «Mover unidades» y mover esperan antes de tomar una fila', async () => {
      let [baja, alta] = [await calle('Calle Primera', 'PRI'), await calle('Calle Segunda', 'SEG')].sort();
      await casa(baja, await edificio(baja, 'T1'), '1');
      const d = { movimientos: [mov(r('calle', baja), r('calle', alta))] };
      const v = await previa(d);
      const cruzar = (pedir: () => Promise<{ status: number }>, estado: number) => enOtra(async (tx) => {
        await tx.query('BEGIN');
        await tx.query("SELECT pg_advisory_xact_lock(hashtext('domicilios:' || $1::text))", [norte]);
        await tx.query('UPDATE calles SET actualizado_en = now() WHERE id = $1', [alta]);
        const p = pedir();
        await esperarBloqueo(db);
        await tx.query('UPDATE calles SET actualizado_en = now() WHERE id = $1', [baja]); // con la fila tomada por la otra, 40P01
        await tx.query('COMMIT');
        expect((await p).status).toBe(estado);
      });
      await cruzar(() => aplicar(d, v.huella).then((x) => x), 200);
      const otra = await calle('Calle Tercera', 'TER');
      [baja, alta] = [otra, alta].sort();
      await cruzar(() => admin().post(`${V}/calles/${alta}/transferir`, { calleDestinoId: baja }).then((x) => x), 200);
    });

    it('importación y «Mover unidades» por la API, a la vez: las dos terminan', async () => {
      const [a, b] = [await calle('Calle Primera', 'PRI'), await calle('Calle Segunda', 'SEG')];
      const [x1, x2] = [await edificio(a, 'T1'), await edificio(b, 'T2')];
      await casa(a, x1, '1');
      await casa(b, x2, '1');
      const libro = async (n: number) => {
        const l = new ExcelJS.Workbook();
        // En orden contrario al de los ids, que es como se cruzaban.
        const orden = [a, b].sort().reverse().map((id) => (id === a ? ['Calle Primera', `PR${n}`] : ['Calle Segunda', `SE${n}`]));
        l.addWorksheet('Calles').addRows([['nombre', 'clave_corta'], ...orden]);
        l.addWorksheet('Titulares').addRows([['clave_externa', 'tipo', 'nombre', 'celular', 'calle', 'edificio', 'interior', 'tenencia'], ...Array.from({ length: 30 }, (_, i) => [`I-${n}-${i}`, 'residente', `Persona ${i}`, '', 'Calle Primera', 'T1', String(100 + n * 30 + i), 'propietario'])]);
        return Buffer.from(await l.xlsx.writeBuffer());
      };
      for (let n = 0; n < 4; n++) {
        const imp = await admin().enviarArchivo(`${V}/importaciones`, await libro(n), 'calles.xlsx');
        expect([imp.status, imp.body.porHoja.Calles.actualizadas]).toEqual([201, 2]); // las dos calles se escriben: ahí se cruzaban
        const [de, hacia] = n % 2 ? [b, a] : [a, b];
        const [conf, tr] = await Promise.all([admin().post(`${V}/importaciones/${imp.body.id}/confirmar`).then((x) => x), admin().post(`${V}/calles/${de}/transferir`, { calleDestinoId: hacia }).then((x) => x)]);
        expect([conf.status, tr.status].every((s) => [200, 409].includes(s))).toBe(true);
        await db.query("DELETE FROM titulares WHERE clave_externa LIKE 'I-%'");
        // Importar otra clave corta no rehace la clave de las casas que ya estaban (así era antes de E4): aquí se alinean para revisar solo el cruce.
        for (const u of await filas('SELECT u.id, u.interior, u.edificio, c.nombre, c.clave_corta FROM unidades u JOIN calles c ON c.id = u.calle_id WHERE c.id = ANY ($1::uuid[])', [[a, b]])) {
          await db.query('UPDATE unidades SET clave = $2 WHERE id = $1', [u.id, derivarUnidad({ nombre: u.nombre, claveCorta: u.clave_corta }, u.edificio, u.interior).clave]);
        }
      }
    });
  });

  it('«Mover unidades»: la calle que queda vacía acepta otra vez una casa suelta; el edificio que ya estaba vacío se respeta', async () => {
    const [de, a] = [await calle('Calle Origen', 'ORI'), await calle('Calle Llegada', 'LLE')];
    await casa(de, await edificio(de, 'Torre M'), '1');
    expect((await admin().post(`${V}/calles/${de}/transferir`, { calleDestinoId: a })).status).toBe(200);
    expect((await caja().post(`${V}/unidades`, { calleId: de, interior: '1' })).body.clave).toBe('ORI-1');
    await edificio(de, 'Torre Nueva');
    expect((await admin().post(`${V}/calles/${de}/transferir`, { calleDestinoId: a })).status).toBe(200);
    expect((await caja().post(`${V}/unidades`, { calleId: de, interior: '2' })).status).toBe(400);
  });

  it('volumen: una calle de 778 casas y 36 edificios, con 5,200 en la privada', async () => {
    const [c, d2] = [await calle('Avenida Ficticia', 'AVE'), await calle('Calle Lejana', 'LEJ')];
    await db.query("INSERT INTO edificios (empresa_id, privada_id, calle_id, nombre, nombre_norm) SELECT empresa_id, privada_id, id, i::text, i::text FROM calles, generate_series(1, 36) i WHERE id = ANY ($1::uuid[]) AND (id = $2 OR i > 0)", [[c], c]);
    await db.query(`INSERT INTO unidades (empresa_id, privada_id, calle_id, edificio_id, edificio, interior, clave, busqueda)
      SELECT e.empresa_id, e.privada_id, e.calle_id, e.id, e.nombre, n::text, 'AVE-' || e.nombre || '-' || n, 'avenida ficticia ' || e.nombre || ' ' || n FROM edificios e, generate_series(1, 22) n WHERE e.calle_id = $1`, [c]);
    await db.query("INSERT INTO unidades (empresa_id, privada_id, calle_id, interior, clave, busqueda) SELECT empresa_id, privada_id, id, n::text, 'LEJ-' || n, 'calle lejana ' || n FROM calles, generate_series(1, 4400) n WHERE id = $1", [d2]);
    const d = { movimientos: [mov(r('calle', c), r('calle', calleUno))] };
    const t0 = Date.now();
    const v = await previa(d);
    const t1 = Date.now();
    expect([v.listo, v.domicilios, v.movimientos[0].filas.length]).toEqual([true, 792, 36]);
    expect((await aplicar(d, v.huella)).status).toBe(200);
    if (process.env.TEST_LOG) process.stderr.write(`mover 792 casas: vista previa ${t1 - t0} ms, aplicar ${Date.now() - t1} ms\n`);
  });
});
