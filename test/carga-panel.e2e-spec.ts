import ExcelJS from 'exceljs';
import { conContexto } from '../src/db/contexto';
import { crearDs, escenarioHttp, conDesde } from './arnes';

interface Fila {
  id: string;
  org: string;
  nombre: string;
  gender: unknown;
  contact: unknown;
  card: string;
  room: unknown;
  floor: unknown;
}

async function leer(buf: Buffer) {
  const libro = new ExcelJS.Workbook();
  await libro.xlsx.load(buf as unknown as ArrayBuffer);
  const hoja = libro.worksheets[0];
  const encabezados = (hoja.getRow(1).values as unknown[]).slice(1);
  const filas: Fila[] = [];
  hoja.eachRow((r, n) => {
    if (n === 1) return;
    const v = r.values as unknown[];
    filas.push({ id: v[1] as string, org: v[2] as string, nombre: v[3] as string, gender: v[4], contact: v[5], card: v[9] as string, room: v[10], floor: v[11] });
  });
  return { hojas: libro.worksheets.map((h) => h.name), encabezados, filas, tipoGender: hoja.getCell('D2').type, tipoId: hoja.getCell('A2').type, tipoRoom: hoja.getCell('J2').type, tipoNombre: hoja.getCell('C2').type };
}

describe('carga al panel (AC-49, AC-50, AC-51, AC-75, REQ-68 a REQ-71)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  const V = '/api/v1';
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte', 'caja.sur']);
  });
  afterAll(() => e.cerrar());

  const descargar = async (u: string, id: string): Promise<Buffer> =>
    (await e.api(u).get(`${V}/cargas/${id}/archivo`).buffer(true).parse((res, cb) => {
      const trozos: Buffer[] = [];
      res.on('data', (c: Buffer) => trozos.push(c));
      res.on('end', () => cb(null, Buffer.concat(trozos)));
    })).body as Buffer;
  const generar = async () => (await e.api('super.norte').post(`${V}/cargas`)).body;

  it('AC-75: caja.norte no genera ni descarga la carga; super.norte y admin.demo sí', async () => {
    for (const u of ['caja.norte', 'caja.sur']) {
      expect((await e.api(u).post(`${V}/cargas`)).status).toBe(403);
      expect((await e.api(u).post(`${V}/cargas/vista-previa`)).status).toBe(403);
      expect((await e.api(u).get(`${V}/cargas`)).status).toBe(403);
      expect((await e.api(u).get(`${V}/cargas/00000000-0000-4000-8000-000000000001/archivo`)).status).toBe(403);
    }
    expect((await e.api('admin.demo').post(`${V}/cargas/vista-previa`)).status).toBe(200);
  });

  it('AC-50: una carga en un paso, con las 11 columnas de la plantilla del panel (REQ-68, 017 S-5) y solo los TAGs en OK, AVISAR o MOROSO', async () => {
    const previa = await e.api('super.norte').post(`${V}/cargas/vista-previa`);
    expect([previa.body.cargaAnteriorId, previa.body.tags, previa.body.filas]).toEqual([null, 6, 6]);
    const org = previa.body.porOrganizacion as { tipo: string; organizacion: string; filas: number; tags: number }[];
    expect(org.map((x) => x.tipo)).toEqual(['residente', 'proveedor', 'escolar', 'visita_programada', 'personal_especial']); // siempre los cinco
    expect([org.reduce((a, x) => a + x.filas, 0), org.reduce((a, x) => a + x.tags, 0)]).toEqual([6, 6]); // la suma cuadra con el total
    expect(org.map((x) => [x.tipo, x.organizacion, x.filas, x.tags])).toEqual([['residente', 'Residente', 2, 2], ['proveedor', 'Proveedor', 1, 1], ['escolar', 'Escolar', 1, 1], ['visita_programada', 'Visitas Programadas', 1, 1], ['personal_especial', 'Personal Especial', 1, 1]]);
    expect(previa.body.entran.map((x: { numero: string; motivo: string }) => [x.numero, x.motivo]).sort()).toEqual([
      ['10000001', 'nuevo'], ['10000003', 'nuevo'], ['10000010', 'nuevo'], ['10000020', 'nuevo'], ['10000040', 'nuevo'], ['10000050', 'nuevo'],
    ]);

    const carga = await generar();
    expect([carga.filas, carga.tags, carga.generadaPor.nombre, carga.salen]).toEqual([6, 6, 'super.norte', []]);
    const xlsx = await leer(await descargar('super.norte', carga.id));
    expect(xlsx.hojas).toEqual(['sheet1']);
    expect(xlsx.encabezados).toEqual(['*Person ID', '*Organization', '*Person Name', '*Gender', 'Contact', 'Email', 'Effective Time', 'Expiry Time', 'Card No.', 'Room No.', 'Floor No.']);
    expect(xlsx.filas.map((f) => [f.org, f.card])).toEqual([
      ['DEMO/Residente', '10000003'], // Ana
      ['DEMO/Residente', '10000001'], // María: sin 10000002, que está en SUSPENDER
      ['DEMO/Proveedor', '10000010'],
      ['DEMO/Escolar', '10000020'],
      ['DEMO/Visitas Programadas', '10000040'],
      ['DEMO/Personal Especial', '10000050'],
    ]);
    expect(xlsx.filas.map((f) => f.nombre)).toEqual(['Residente 1000001', 'Residente 1000002', 'Proveedor 1000003', 'Escuelas 1000004', 'VPIA 1000005', 'Personal Especial 1000006']);
    expect(xlsx.filas.map((f) => f.id)).toEqual(['1000001', '1000002', '1000003', '1000004', '1000005', '1000006']);
    expect(xlsx.filas.every((f) => f.gender === 1 && f.room === 1 && [f.contact, f.floor].every((x) => x === null || x === undefined || x === ''))).toBe(true);
    expect([xlsx.tipoGender, xlsx.tipoRoom, xlsx.tipoId, xlsx.tipoNombre]).toEqual([ExcelJS.ValueType.Number, ExcelJS.ValueType.Number, ExcelJS.ValueType.String, ExcelJS.ValueType.String]); // Gender y Room No. son número; Person ID y Person Name, texto
    expect(JSON.stringify(xlsx.filas)).not.toMatch(/Mar[ií]a|Ana|Jos[eé]|Luis|Jardines/); // Person Name es sintético: nunca lleva el nombre del titular
  });

  it('AC-50: el Person ID y el Person Name de cada fila son los mismos en dos cargas seguidas', async () => {
    const [primera] = (await e.api('super.norte').get(`${V}/cargas`)).body;
    const otra = await generar();
    const a = await leer(await descargar('super.norte', primera.id));
    const b = await leer(await descargar('super.norte', otra.id));
    expect(b.filas).toEqual(a.filas);
  });

  it('AC-50: un titular con 7 TAGs vigentes ocupa 2 filas con Person ID distintos (5 y 2 TAGs separados por ;)', async () => {
    const alta = await e.api('caja.norte').post(`${V}/titulares`, { tipo: 'visita_programada', nombre: 'Visita Con Siete', celular: '8710000099', tags: Array.from({ length: 7 }, (_, i) => ({ numero: `1000009${i}` })) });
    expect(alta.status).toBe(201);
    const carga = await generar();
    const xlsx = await leer(await descargar('super.norte', carga.id));
    const filas = xlsx.filas.filter((f) => f.card.includes('1000009'));
    expect(filas.map((f) => f.card.split(';').length)).toEqual([5, 2]);
    expect(filas[0].card).toBe('10000090;10000091;10000092;10000093;10000094');
    expect(new Set(filas.map((f) => f.id)).size).toBe(2);
    expect(filas.every((f) => f.org === 'DEMO/Visitas Programadas')).toBe(true);
  });

  it('AC-49 (spec 017): un TAG cancelado sale de la carga aunque esté pagado y vuelve al reactivarlo; sacar y reintegrar ya no existen (400)', async () => {
    const enCarga = async () => (await e.api('super.norte').post(`${V}/cargas/vista-previa`)).body;
    const estado = (n: string, accion: string, motivo: string) => e.api('super.norte').post(`${V}/tags/${e.ids.tags[`norte:${n}`]}/estado`, { accion, motivo });
    const base = await enCarga();
    expect((await estado('10000003', 'sacar', 'Robo')).status).toBe(400);
    expect((await estado('10000003', 'cancelar', 'Robo')).status).toBe(200);
    const sin = await enCarga();
    expect(sin.salen.map((x: { numero: string; motivo: string }) => [x.numero, x.motivo])).toEqual([['10000003', 'CANCELADO']]);
    expect(sin.tags).toBe(base.tags - 1);
    expect((await estado('10000003', 'reactivar', 'Apareció')).status).toBe(200);
    expect((await enCarga()).tags).toBe(base.tags);
    await estado('10000001', 'cancelar', 'Baja');
    expect((await enCarga()).salen.map((x: { numero: string; motivo: string }) => [x.numero, x.motivo])).toEqual([['10000001', 'CANCELADO']]);
    expect((await estado('10000001', 'reintegrar', 'x')).status).toBe(400);
  });

  it('AC-51: el resumen previo muestra 10000002 como alta; cada carga se guarda con fecha, usuario, filas y TAGs y se descarga igual que se generó', async () => {
    const anterior = await generar(); // sin 10000002 (SUSPENDER)
    const bytesAntes = await descargar('super.norte', anterior.id);
    await e.api('caja.norte').post(`${V}/tickets`, await conDesde(e.api('caja.norte'), { titularId: e.ids.titulares.maria, metodo: 'efectivo', totalEsperadoCentavos: 27000, renglones: [{ tagId: e.ids.tags['norte:10000002'], esquema: 'mensual', meses: 3 }] })).set('Idempotency-Key', 'cp-1');

    const previa = await e.api('super.norte').post(`${V}/cargas/vista-previa`);
    expect(previa.body.cargaAnteriorId).toBe(anterior.id);
    expect(previa.body.entran.map((x: { numero: string; motivo: string; titular: string }) => [x.numero, x.motivo, x.titular])).toEqual([['10000002', 'pagó', 'María Ejemplo']]);
    expect(previa.body.salen).toEqual([]);

    const nueva = await generar();
    expect(nueva.entran).toHaveLength(1);
    const lista = (await e.api('admin.demo').get(`${V}/cargas`)).body;
    expect(lista[0]).toMatchObject({ id: nueva.id, tags: anterior.tags + 1, generadaPor: { nombre: 'super.norte' } });
    expect(lista.find((c: { id: string }) => c.id === anterior.id)).toMatchObject({ filas: anterior.filas, tags: anterior.tags });
    expect((await descargar('admin.demo', anterior.id)).equals(bytesAntes)).toBe(true);
    expect((await leer(await descargar('super.norte', nueva.id))).filas.some((f) => f.card.includes('10000002'))).toBe(true);
  });

  it('AC-25 (003/REQ-27): tras una reposición, el TAG nuevo entra y el anterior sale con motivo REPOSICION y "reemplazado por"; la carga descargada lo refleja', async () => {
    const anterior = await generar(); // 10000002 ya pagado (AC-51)
    const r = await e.api('caja.norte').post(`${V}/tickets`, await conDesde(e.api('caja.norte'), {
      titularId: e.ids.titulares.maria, metodo: 'efectivo', totalEsperadoCentavos: 15000, renglones: [], extras: { reposicion: [{ tagAnteriorId: e.ids.tags['norte:10000002'], numeroNuevo: '10000777' }] },
    })).set('Idempotency-Key', 'cp-repo');
    expect(r.status).toBe(201);

    const previa = (await e.api('super.norte').post(`${V}/cargas/vista-previa`)).body;
    expect(previa.cargaAnteriorId).toBe(anterior.id);
    expect(previa.entran.map((x: { numero: string; motivo: string; reemplazadoPor: unknown }) => [x.numero, x.motivo, x.reemplazadoPor])).toEqual([['10000777', 'nuevo', null]]);
    expect(previa.salen).toEqual([{ tagId: e.ids.tags['norte:10000002'], numero: '10000002', titular: 'María Ejemplo', motivo: 'REPOSICION', suspension: null, reemplazadoPor: { tagId: r.body.tagsCreados[0].tagId, numero: '10000777' } }]);
    expect(previa.tags).toBe(anterior.tags); // entra uno y sale uno

    const nueva = await generar();
    expect(nueva.salen.map((x: { numero: string; motivo: string }) => [x.numero, x.motivo])).toEqual([['10000002', 'REPOSICION']]);
    const { filas } = await leer(await descargar('super.norte', nueva.id));
    expect(filas.some((f) => f.card.includes('10000777'))).toBe(true);
    expect(filas.some((f) => f.card.includes('10000002'))).toBe(false);
  });

  it('una carga de otra privada no se descarga y la bitácora guarda quién la generó', async () => {
    const [una] = (await e.api('super.norte').get(`${V}/cargas`)).body;
    await e.api('admin.demo').put(`${V}/sesion/privada`, { privadaId: e.ids.privadas.sur });
    expect((await e.api('admin.demo').get(`${V}/cargas/${una.id}/archivo`)).status).toBe(404);
    expect((await e.api('admin.demo').get(`${V}/cargas`)).body).toEqual([]);
    const log = await e.api('super.norte').get(`${V}/bitacora?entidad=carga_panel`);
    expect(log.body.items[0]).toMatchObject({ accion: 'generar', usuarioId: e.ids.usuarios['super.norte'] });
  });

  it('con 15,000 TAGs sintéticos genera en 30 s o menos', async () => {
    const ds = crearDs(e.base.urlApp, 2);
    await ds.initialize();
    const { norte } = e.ids.privadas;
    await conContexto(ds, { empresaId: e.ids.empresas.innovaccess, privadas: [norte], rol: 'supervisor' }, async (m) => {
      await m.query(
        `INSERT INTO titulares (id, empresa_id, privada_id, tipo, nombre, busqueda, celular)
         SELECT gen_random_uuid(), $1, $2, 'proveedor', 'Sintetico ' || lpad(i::text, 5, '0'), 'sintetico', '87100' || lpad(i::text, 5, '0') FROM generate_series(1, 5000) i`,
        [e.ids.empresas.innovaccess, norte],
      );
      await m.query(
        `INSERT INTO tags (id, empresa_id, privada_id, numero, titular_id, pagado_hasta)
         SELECT gen_random_uuid(), $1, $2, lpad((30000000 + s.n * 3 + k)::text, 8, '0'), s.id, date '2026-12-01'
         FROM (SELECT id, row_number() OVER (ORDER BY nombre) AS n FROM titulares WHERE privada_id = $2 AND nombre LIKE 'Sintetico %') s, generate_series(0, 2) k`,
        [e.ids.empresas.innovaccess, norte],
      );
    });
    await ds.destroy();
    // Tras una carga masiva el autovacuum recalcula las estadísticas en segundos; aquí se hace al momento.
    const dueno = crearDs(e.base.urlOwner, 1);
    await dueno.initialize();
    await dueno.query('ANALYZE tags');
    await dueno.query('ANALYZE titulares');
    await dueno.destroy();
    const t0 = Date.now();
    const carga = await generar();
    const ms = Date.now() - t0;
    expect(carga.tags).toBeGreaterThanOrEqual(15000);
    expect(ms).toBeLessThan(30_000);
    const xlsx = await leer(await descargar('super.norte', carga.id));
    expect(xlsx.filas.length).toBe(carga.filas);
    expect(carga.filas).toBeGreaterThanOrEqual(5000);
  }, 120_000);
});
