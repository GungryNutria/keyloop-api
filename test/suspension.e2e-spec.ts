import ExcelJS from 'exceljs';
import { Client } from 'pg';
import { diasAlCorte, type TipoDia } from '../src/core/calendario';
import { DIA_MAXIMO_CORTE, suspension } from '../src/core/estado-cobranza';
import { suspendeEl } from '../src/core/fechas-cobranza';
import { sumarDias } from '../src/core/meses';
import { sqlSuspension } from '../src/modulos/busqueda/suspension-sql';
import { escenarioHttp, conDesde } from './arnes';

/**
 * Spec 017, S-2 (T-0 D-3; decisión del Chief del 2026-12-17): etiqueta derivada `suspension` en ficha, casa, cobro,
 * ticket y carga; `tagsMorosos` y el filtro `estado` de la búsqueda (con su SQL, equivalente a la regla TS), y la
 * comparación del ESTATUS de la importación. Con D = 15, N = 10 y gracia 0, los TAGs de María (F1): 10000001 pagado
 * hasta 2026-11 (vence el 15-dic) y 10000002 pagado hasta 2026-09.
 */
const V = '/api/v1';
type Escenario = Awaited<ReturnType<typeof escenarioHttp>>;
interface TagVista { numero: string; estadoCobranza: string; suspension: string | null }
interface Resultado { tipo: string; titularNombre: string | null; coincide: string; tagsEnSuspender: number; tagsMorosos: number }

const configurar = async (e: Escenario, cambios: object) => {
  const r = await e.api('admin.demo').patch(`${V}/configuracion`, cambios);
  expect([r.status, r.body.codigo]).toEqual([200, undefined]);
};
const ficha = async (e: Escenario, titular: string) => (await e.api('caja.norte').get(`${V}/titulares/${titular}`)).body;
const etiquetas = async (e: Escenario, titular: string) => (await ficha(e, titular)).tags.map((t: TagVista) => [t.numero, t.estadoCobranza, t.suspension]);
const buscar = async (e: Escenario, consulta: string): Promise<Resultado[]> => (await e.api('caja.norte').get(`${V}/busqueda?${consulta}`)).body.resultados;
const entran = async (e: Escenario): Promise<string[]> => (await e.api('super.norte').post(`${V}/cargas/vista-previa`)).body.entran.map((x: { numero: string }) => x.numero);
const tarifaConCuota = async (e: Escenario) => {
  const r = await e.api('admin.demo').post(`${V}/tarifas`, {
    mensualResidente: 9000, mensualProveedor: 11500, mensualPersonalEspecial: 0, cicloEscolar: 20000, nuevoTag: 20000, reposicion: 15000, portaTag: 3000,
    ivaBp: 1600, mensualUnidad: 25000,
  });
  expect(r.status).toBe(201);
};

async function xlsx(hojas: Record<string, string[][]>): Promise<Buffer> {
  const libro = new ExcelJS.Workbook();
  for (const [nombre, filas] of Object.entries(hojas)) {
    const ws = libro.addWorksheet(nombre);
    for (const f of filas) ws.addRow(f);
  }
  return Buffer.from(await libro.xlsx.writeBuffer());
}

describe('suspension (spec 017, D-3): hoy 2026-12-26, primer corte', () => {
  let e: Escenario;
  let db: Client;
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte'], { hoy: '2026-12-26' });
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    await configurar(e, { mesesGracia: 0, diaInicioPeriodo: 15, diasParaPagar: 10 });
  });
  afterAll(async () => {
    await db.end();
    await e.cerrar();
  });

  it('el SQL del filtro (sqlSuspension) da lo mismo que la regla TS en la matriz de bordes (D = 1..28, N = 0..28 − D, g = 0..2)', async () => {
    const filas: { p: string | null; s: boolean; h: string; g: number; d: number; n: number }[] = [];
    for (let d = 1; d <= 28; d += 1) {
      for (let n = 0; d + n <= DIA_MAXIMO_CORTE; n += 1) {
        for (const g of [0, 1, 2]) {
          for (const p of ['2026-11', '2026-12', '2027-01', '2028-01']) {
            const suspende = suspendeEl(p, g, d, n, null);
            const moroso = suspendeEl(p, g + 1, d, n, null);
            for (const h of [sumarDias(suspende, -1), suspende, sumarDias(moroso, -1), moroso, sumarDias(moroso, 400)]) filas.push({ p, s: false, h, g, d, n });
            filas.push({ p, s: true, h: moroso, g, d, n });
          }
          filas.push({ p: null, s: false, h: '2026-12-26', g, d, n });
        }
      }
    }
    const expr = sqlSuspension({ pagadoHasta: 'x.p', sinCobro: 'x.s', hoy: 'x.h', gracia: 'x.g', aviso: '7', dia: 'x.d', diasPagar: 'x.n' });
    const r = await db.query(
      `SELECT ${expr} AS s FROM unnest($1::date[], $2::boolean[], $3::date[], $4::int[], $5::int[], $6::int[]) WITH ORDINALITY AS x(p, s, h, g, d, n, i) ORDER BY x.i`,
      [filas.map((f) => (f.p ? `${f.p}-01` : null)), filas.map((f) => f.s), filas.map((f) => f.h), filas.map((f) => f.g), filas.map((f) => f.d), filas.map((f) => f.n)],
    );
    const fallas = filas.flatMap((f, i) => {
      const ts = suspension({ pagadoHasta: f.p, sinCobro: f.s, hoy: f.h, mesesGracia: f.g, diasAviso: 7, diaInicio: f.d, diasParaPagar: f.n, calendario: null });
      return ts === r.rows[i].s ? [] : [`${f.d}/${f.n} g${f.g} ${f.p} ${f.s} ${f.h}: TS ${ts} SQL ${r.rows[i].s}`];
    });
    expect(fallas).toEqual([]);
    expect(new Set(r.rows.map((x: { s: string | null }) => x.s))).toEqual(new Set([null, 'SUSPENDIDO', 'MOROSO']));
  });

  it('SCRUM-92: el SQL de la búsqueda con `diasAlCorte` = suspension() con el calendario, cada día de febrero a abril de 2027', async () => {
    const calendario = { aplicaDesde: '2027-01', dias: new Map([['2027-03-01', 'inhabil'], ['2027-03-29', 'posponer'], ['2027-03-30', 'inhabil']] as [string, TipoDia][]) };
    const filas = Array.from({ length: 89 }, (_, i) => sumarDias('2027-02-01', i)).flatMap((h) => [0, 1].flatMap((g) => ['2026-11', '2026-12', '2027-01', '2027-02'].map((p) => ({ h, g, p }))));
    const expr = sqlSuspension({ pagadoHasta: 'x.p', sinCobro: 'false', hoy: 'x.h', gracia: 'x.g', aviso: '7', dia: '15', diasPagar: 'x.n' });
    const r = await db.query(`SELECT ${expr} AS s FROM unnest($1::date[], $2::date[], $3::int[], $4::int[]) WITH ORDINALITY AS x(p, h, g, n, i) ORDER BY x.i`, [
      filas.map((f) => `${f.p}-01`), filas.map((f) => f.h), filas.map((f) => f.g), filas.map((f) => diasAlCorte(f.h, 15, 10, calendario)),
    ]);
    const ts = filas.map((f) => suspension({ pagadoHasta: f.p, sinCobro: false, hoy: f.h, mesesGracia: f.g, diasAviso: 7, diaInicio: 15, diasParaPagar: 10, calendario }));
    expect(r.rows.map((x: { s: string | null }) => x.s)).toEqual(ts);
    expect(new Set(ts)).toEqual(new Set([null, 'SUSPENDIDO', 'MOROSO']));
  });

  it('ficha: 1 corte sin pagar = SUSPENDIDO, 2 o más = MOROSO; fuera de SUSPENDER la etiqueta es nula', async () => {
    expect(await etiquetas(e, e.ids.titulares.maria)).toEqual([
      ['10000001', 'SUSPENDER', 'SUSPENDIDO'],
      ['10000002', 'SUSPENDER', 'MOROSO'],
    ]);
    expect(await etiquetas(e, e.ids.titulares.ana)).toEqual([['10000003', 'AVISAR', null]]);
    expect((await etiquetas(e, e.ids.titulares.visita)).map(([, , s]: unknown[]) => s)).toEqual([null]);
  });

  it('búsqueda: tagsEnSuspender cuenta los dos y tagsMorosos solo el de 2 cortes', async () => {
    expect((await buscar(e, 'q=ejemplo'))[0]).toMatchObject({ titularNombre: 'María Ejemplo', tagsEnSuspender: 2, tagsMorosos: 1 });
    expect((await buscar(e, 'q=prueba'))[0]).toMatchObject({ titularNombre: 'Ana Prueba', tagsEnSuspender: 0, tagsMorosos: 0 });
  });

  it('búsqueda ?estado: filtra en el servidor, combinable con el texto; sin texto lista los titulares; valor inválido o sin q ni estado → 400', async () => {
    const nombres = (r: Resultado[]) => [...new Set(r.map((x) => x.titularNombre))].sort();
    const moroso = await buscar(e, 'estado=moroso');
    const suspendido = await buscar(e, 'estado=suspendido');
    // moroso = cualquier corte (decisión del Chief, 2026-12-18): basta un TAG en SUSPENDER
    expect(moroso.every((x) => x.tipo === 'titular' && x.coincide === 'estado' && x.tagsEnSuspender > 0)).toBe(true);
    // spec 019: `suspendido` ya es la suspensión de un supervisor o administrador; aquí nadie está suspendido
    expect(suspendido).toEqual([]);
    expect(nombres(moroso)).toContain('María Ejemplo');
    expect(nombres(moroso)).not.toContain('Ana Prueba');
    // con texto: el mismo orden de la búsqueda, solo los que cumplen
    expect(nombres(await buscar(e, 'q=ejemplo&estado=moroso'))).toEqual(['María Ejemplo']);
    expect(await buscar(e, 'q=prueba&estado=moroso')).toEqual([]);
    expect((await buscar(e, 'q=10000001&estado=moroso'))[0]).toMatchObject({ tipo: 'tag', titularNombre: 'María Ejemplo' });
    // la unidad no sale con el filtro; sus habitantes sí, si cumplen
    const porUnidad = await buscar(e, 'q=UNO-A-101&estado=moroso');
    expect(porUnidad.some((x) => x.tipo === 'unidad')).toBe(false);
    expect(porUnidad.map((x) => x.titularNombre)).toContain('María Ejemplo');
    expect((await buscar(e, 'q=UNO-A-101')).some((x) => x.tipo === 'unidad')).toBe(true); // discriminante: sin filtro sí sale
    expect((await e.api('caja.norte').get(`${V}/busqueda?estado=otro`)).status).toBe(400);
  });

  it('búsqueda ?estado=moroso incluye el 1er corte; ?estado=suspendido (spec 019) ya no es el 1er corte', async () => {
    // Pasa María a solo su TAG de 1 corte: el de 2 cortes queda cancelado (discriminante contra el filtro viejo).
    const tag2 = e.ids.tags['norte:10000002'];
    await db.query(`UPDATE tags SET estado_admin = 'cancelado' WHERE id = $1`, [tag2]);
    try {
      expect((await buscar(e, 'q=ejemplo'))[0]).toMatchObject({ titularNombre: 'María Ejemplo', tagsEnSuspender: 1, tagsMorosos: 0 });
      const moroso = await buscar(e, 'estado=moroso');
      expect(moroso.map((x) => x.titularNombre)).toContain('María Ejemplo'); // antes (solo 2 cortes) no salía
      expect(moroso.find((x) => x.titularNombre === 'María Ejemplo')).toMatchObject({ tagsMorosos: 0 });
      const r = await e.api('caja.norte').get(`${V}/busqueda?estado=suspendido`);
      expect(r.status).toBe(200);
      expect((r.body.resultados as Resultado[]).map((x) => x.titularNombre)).not.toContain('María Ejemplo');
    } finally {
      await db.query(`UPDATE tags SET estado_admin = 'activo' WHERE id = $1`, [tag2]);
    }
    // con solo el TAG de 2 cortes, sigue en moroso y no en suspendido
    const tag1 = e.ids.tags['norte:10000001'];
    await db.query(`UPDATE tags SET estado_admin = 'cancelado' WHERE id = $1`, [tag1]);
    try {
      expect((await buscar(e, 'estado=moroso')).map((x) => x.titularNombre)).toContain('María Ejemplo');
      expect((await buscar(e, 'estado=suspendido')).map((x) => x.titularNombre)).not.toContain('María Ejemplo');
    } finally {
      await db.query(`UPDATE tags SET estado_admin = 'activo' WHERE id = $1`, [tag1]);
    }
    expect((await e.api('caja.norte').get(`${V}/busqueda`)).status).toBe(400);
  });

  it('la etiqueta no cambia la carga: Suspendido y Moroso quedan fuera igual', async () => {
    const carga = await entran(e);
    expect(carga).not.toContain('10000001');
    expect(carga).not.toContain('10000002');
    expect(carga).toContain('10000003');
  });

  it('cobro: la propuesta trae suspensionActual y la vista previa suspensionActual › suspensionNueva por TAG', async () => {
    const prop = (await e.api('caja.norte').get(`${V}/cobro/propuesta?titularId=${e.ids.titulares.maria}`)).body;
    expect(prop.renglones.map((x: { numero: string; estadoActual: string; suspensionActual: string | null }) => [x.numero, x.estadoActual, x.suspensionActual])).toEqual([
      ['10000001', 'SUSPENDER', 'SUSPENDIDO'],
      ['10000002', 'SUSPENDER', 'MOROSO'],
    ]);
    const r = await e.api('caja.norte').post(`${V}/cobro/vista-previa`, {
      titularId: e.ids.titulares.maria, metodo: 'efectivo',
      renglones: [{ tagId: e.ids.tags['norte:10000001'], esquema: 'mensual', meses: 1 }, { tagId: e.ids.tags['norte:10000002'], esquema: 'mensual', meses: 2 }],
    });
    expect(r.status).toBe(200);
    expect(r.body.tags.map((t: { numero: string; estadoActual: string; suspensionActual: string | null; estadoNuevo: string; suspensionNueva: string | null }) => [t.numero, t.estadoActual, t.suspensionActual, t.estadoNuevo, t.suspensionNueva])).toEqual([
      ['10000001', 'SUSPENDER', 'SUSPENDIDO', 'AVISAR', null],
      ['10000002', 'SUSPENDER', 'MOROSO', 'SUSPENDER', 'SUSPENDIDO'],
    ]);
  });

  it('importación: ESTATUS MOROSO coincide con cualquier SUSPENDER de Keyloop (cualquier corte); SUSPENDER también', async () => {
    const archivo = await xlsx({
      Titulares: [['clave_externa', 'tipo', 'nombre', 'celular', 'calle', 'edificio', 'interior', 'tenencia'], ['S-9', 'residente', 'Etiqueta Demo', '8710000399', 'Calle Uno', 'Torre B', '204', 'propietario']],
      Tags: [
        ['numero', 'titular', 'pagado_hasta', 'estatus'],
        ['30000101', 'S-9', '2026-09', 'MOROSO'], // Keyloop SUSPENDER/MOROSO: coincide (antes era diferencia)
        ['30000102', 'S-9', '2026-11', 'MOROSO'], // Keyloop SUSPENDER/SUSPENDIDO: coincide (1er corte = Moroso)
        ['30000103', 'S-9', '2026-11', 'SUSPENDER'],
        ['30000104', 'S-9', '2026-09', 'SUSPENDER'],
      ],
    });
    const r = await e.api('admin.demo').enviarArchivo(`${V}/importaciones`, archivo, 'etiquetas.xlsx');
    expect(r.body.errores).toEqual([]);
    const por = Object.fromEntries(r.body.tags.map((t: { numero: string; estadoKeyloop: string; diferencia: boolean }) => [t.numero, [t.estadoKeyloop, t.diferencia]]));
    expect(por).toEqual({ 30000101: ['SUSPENDER', false], 30000102: ['SUSPENDER', false], 30000103: ['SUSPENDER', false], 30000104: ['SUSPENDER', false] });
    expect(r.body.diferenciasEstatus.porTag).toBe(0);
    // totales coherentes con porTag: los dos MOROSO del Excel coinciden y cuentan en MOROSO
    expect(r.body.diferenciasEstatus.totales.excel).toEqual({ MOROSO: 2, SUSPENDER: 2 });
    expect(r.body.diferenciasEstatus.totales.keyloop).toMatchObject({ MOROSO: 2, SUSPENDER: 2 });
  });

  it('carga: las salidas por SUSPENDER traen su etiqueta (SUSPENDIDO o MOROSO)', async () => {
    // Con gracia 2 y N = 13 los dos TAGs de María siguen en la carga; al volver a g = 0, N = 10 salen.
    await configurar(e, { mesesGracia: 2, diasParaPagar: 13 });
    expect(await entran(e)).toEqual(expect.arrayContaining(['10000001', '10000002']));
    expect((await e.api('super.norte').post(`${V}/cargas`)).status).toBe(201);
    await configurar(e, { mesesGracia: 0, diasParaPagar: 10 });
    const salen = (await e.api('super.norte').post(`${V}/cargas/vista-previa`)).body.salen as { numero: string; motivo: string; suspension: string | null }[];
    expect(salen.filter((x) => ['10000001', '10000002'].includes(x.numero)).map((x) => [x.numero, x.motivo, x.suspension])).toEqual([
      ['10000001', 'SUSPENDER', 'SUSPENDIDO'],
      ['10000002', 'SUSPENDER', 'MOROSO'],
    ]);
    expect(salen.filter((x) => x.motivo !== 'SUSPENDER').every((x) => x.suspension === null)).toBe(true);
  });

  it('casa (por_unidad): UNO-A-101 pagada hasta 2026-11 queda SUSPENDIDO; una al corriente, nula', async () => {
    await tarifaConCuota(e);
    expect((await e.api('admin.demo').patch(`${V}/configuracion`, { modalidadCobro: 'por_unidad' })).status).toBe(200);
    expect((await ficha(e, e.ids.titulares.maria)).casa).toMatchObject({ clave: 'UNO-A-101', pagadoHasta: '2026-11', estadoCobranza: 'SUSPENDER', suspension: 'SUSPENDIDO' });
    expect((await ficha(e, e.ids.titulares.jose)).casa).toMatchObject({ clave: 'UNO-B-204', estadoCobranza: 'AVISAR', suspension: null });
  });
});

describe('búsqueda ?estado (spec 017, D-3): con más de 10 coincidencias filtra antes del límite', () => {
  let e: Escenario;
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'caja.norte'], { hoy: '2026-12-26' });
    await configurar(e, { mesesGracia: 0, diaInicioPeriodo: 15, diasParaPagar: 10 });
  });
  afterAll(() => e.cerrar());

  it('12 titulares "Filtro Lote" al corriente y el último por nombre Moroso: sin filtro no sale (límite 10); con ?estado=moroso sí', async () => {
    const titulares = [['clave_externa', 'tipo', 'nombre', 'celular', 'calle', 'edificio', 'interior', 'tenencia']];
    const tags = [['numero', 'titular', 'pagado_hasta', 'estatus']];
    for (let i = 1; i <= 12; i += 1) {
      const n = String(i).padStart(2, '0');
      titulares.push([`FL-${n}`, 'residente', `Filtro Lote ${n}`, `87100005${n}`, 'Calle Uno', 'Torre B', '204', 'propietario']);
      tags.push([`300005${n}`, `FL-${n}`, '2027-06', '']);
    }
    titulares.push(['FL-Z', 'residente', 'Filtro Lote Zeta', '8710000599', 'Calle Uno', 'Torre B', '204', 'propietario']);
    tags.push(['30000599', 'FL-Z', '2026-09', '']); // 3 cortes sin pagar al 26-dic: Moroso
    const subida = await e.api('admin.demo').enviarArchivo(`${V}/importaciones`, await xlsx({ Titulares: titulares, Tags: tags }), 'lote.xlsx');
    expect(subida.body.errores).toEqual([]);
    expect((await e.api('admin.demo').post(`${V}/importaciones/${subida.body.id}/confirmar`)).status).toBe(200);

    const sinFiltro = await buscar(e, 'q=filtro%20lote');
    expect(sinFiltro).toHaveLength(10);
    expect(sinFiltro.map((x) => x.titularNombre)).not.toContain('Filtro Lote Zeta'); // discriminante: filtrar después del límite daría []
    const conFiltro = await buscar(e, 'q=filtro%20lote&estado=moroso');
    expect(conFiltro.map((x) => [x.tipo, x.titularNombre, x.tagsMorosos])).toEqual([['titular', 'Filtro Lote Zeta', 1]]);
    expect(await buscar(e, 'q=filtro%20lote&estado=suspendido')).toEqual([]);
    // q de 1 carácter con estado: igual que sin texto (documentado en ConsultaBusquedaDto.q)
    expect((await buscar(e, 'q=f&estado=moroso')).map((x) => x.titularNombre)).toEqual((await buscar(e, 'estado=moroso')).map((x) => x.titularNombre));
    expect(await buscar(e, 'q=f')).toEqual([]);
  });
});

describe('suspension (spec 017, D-3): hoy 2027-01-26, segundo corte', () => {
  let e: Escenario;
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte'], { hoy: '2027-01-26' });
    await configurar(e, { mesesGracia: 0, diaInicioPeriodo: 15, diasParaPagar: 10 });
  });
  afterAll(() => e.cerrar());

  it('el TAG pagado hasta 2026-11 pasa a MOROSO el 26-ene; la búsqueda cuenta los dos como morosos', async () => {
    expect(await etiquetas(e, e.ids.titulares.maria)).toEqual([
      ['10000001', 'SUSPENDER', 'MOROSO'],
      ['10000002', 'SUSPENDER', 'MOROSO'],
    ]);
    expect((await buscar(e, 'q=ejemplo'))[0]).toMatchObject({ tagsEnSuspender: 2, tagsMorosos: 2 });
    expect(await buscar(e, 'q=ejemplo&estado=suspendido')).toEqual([]);
  });

  it('ticket (creado y su detalle): suspensionActual › suspensionNueva por TAG (José, 10000004 pagado hasta 2026-07)', async () => {
    const borrador = { titularId: e.ids.titulares.jose, metodo: 'efectivo', renglones: [{ tagId: e.ids.tags['norte:10000004'], esquema: 'mensual', meses: 5 }] };
    const previa = await e.api('caja.norte').post(`${V}/cobro/vista-previa`, borrador);
    const r = await e.api('caja.norte').post(`${V}/tickets`, await conDesde(e.api('caja.norte'), { ...borrador, totalEsperadoCentavos: previa.body.totalCentavos })).set('Idempotency-Key', 'susp-1');
    expect(r.status).toBe(201);
    const fila = (b: { tags: { estadoActual: string; suspensionActual: string | null; estadoNuevo: string; suspensionNueva: string | null; pagadoHastaNuevo: string }[] }) =>
      b.tags.map((t) => [t.estadoActual, t.suspensionActual, t.pagadoHastaNuevo, t.estadoNuevo, t.suspensionNueva]);
    expect(fila(r.body)).toEqual([['SUSPENDER', 'MOROSO', '2026-12', 'SUSPENDER', 'SUSPENDIDO']]);
    expect(fila((await e.api('caja.norte').get(`${V}/tickets/${r.body.id}`)).body)).toEqual([['SUSPENDER', 'MOROSO', '2026-12', 'SUSPENDER', 'SUSPENDIDO']]);
  });

  it('casa (por_unidad): UNO-A-101 pagada hasta 2026-11 ya es MOROSO', async () => {
    await tarifaConCuota(e);
    expect((await e.api('admin.demo').patch(`${V}/configuracion`, { modalidadCobro: 'por_unidad' })).status).toBe(200);
    expect((await ficha(e, e.ids.titulares.maria)).casa).toMatchObject({ clave: 'UNO-A-101', estadoCobranza: 'SUSPENDER', suspension: 'MOROSO' });
  });
});
