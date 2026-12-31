import ExcelJS from 'exceljs';
import { Client } from 'pg';
import type { Config } from '../src/comun/config';
import { CONFIG } from '../src/db/db.module';
import { conDesde, CONTRASENA_F1R, crearDs, entrar, escenarioHttp, escenarioResidente, esperarBloqueo, probar } from './arnes';
import { CELULARES_F1R } from '../src/db/semillas-f1r';
import { openpayFalso } from './openpay-falso';
import type { DataSource } from 'typeorm';

/**
 * SCRUM-92: el calendario de cobro. D = 15, N = 10 y gracia 0: el corte fijo de febrero de 2027 es el viernes 26; recorrido, el lunes 1 de marzo.
 * TAGs de María: 10000001 y 10000002. Todo es inventado.
 */
const V = '/api/v1';
const RUTA = `${V}/configuracion/calendario`;

interface Mes { periodo: string; corte: string; corteBase: string; ultimoDiaPago: string; recorrido: number; editable: boolean }
type Api = Awaited<ReturnType<typeof entrar>>['api'];
const configurar = async (api: Api, cambios: object) => {
  const r = await api.patch(`${V}/configuracion`, cambios);
  expect([r.status, r.body.codigo]).toEqual([200, undefined]);
};
const REGLAS = { mesesGracia: 0, diaInicioPeriodo: 15, diasParaPagar: 10 };
const mes = (b: { meses: Mes[] }, periodo: string) => b.meses.find((m) => m.periodo === periodo) as Mes;
/** Un calendario ya activo, como lo dejaría un guardado anterior. */
const activar = async (db: Client, privada: string, inhabiles: string[] = [], aplicaDesde = '2027-01-01') => {
  await db.query('INSERT INTO calendarios_cobro (empresa_id, privada_id, aplica_desde) SELECT empresa_id, id, $2 FROM privadas WHERE id = $1', [privada, aplicaDesde]);
  await db.query('INSERT INTO calendario_dias (empresa_id, privada_id, fecha) SELECT empresa_id, id, unnest($2::date[]) FROM privadas WHERE id = $1', [privada, inhabiles]);
};

describe('AC-6: las consultas que deciden el servicio dan el mismo estado el mismo día', () => {
  let e: Awaited<ReturnType<typeof escenarioResidente>>;
  let f: ReturnType<typeof openpayFalso>;
  let admin: Api;
  let token: string;
  const UNO = '10000001';
  const DOS = '10000002';

  beforeAll(async () => {
    f = openpayFalso();
    e = await escenarioResidente({ hoy: '2027-02-27', pasarela: f.pasarela, medio: 'spei' });
    admin = (await entrar(e.app, 'admin.demo')).api;
    await admin.put(`${V}/sesion/privada`, { privadaId: e.ids.privadas.norte });
    await configurar(admin, REGLAS);
    await activar(e.admin, e.ids.privadas.norte);
    await e.admin.query('UPDATE privadas SET pagos_en_linea_activo = true WHERE id = $1', [e.ids.privadas.norte]);
    // Un padre de familia que también debe solo febrero, para el conteo del switch de padres.
    await e.admin.query("UPDATE tags SET pagado_hasta = '2027-01-01' WHERE numero = '10000020'");
    // El TAG 1 debe solo febrero; el 2 debe enero y febrero.
    await e.admin.query("UPDATE tags SET pagado_hasta = CASE numero WHEN $1 THEN date '2027-01-01' ELSE date '2026-12-01' END WHERE numero IN ($1, $2)", [UNO, DOS]);
    token = (await e.api().post(`${V}/residente/sesion`, { celular: CELULARES_F1R.maria, contrasena: CONTRASENA_F1R })).body.token;
  });
  afterAll(() => e.cerrar());

  const maria = () => e.ids.titulares.maria;
  /** Qué dice cada consulta de los dos TAGs. `importados`: el pagado hasta de cada uno, para subirlo en un Excel. */
  const todas = async (hoy: string, importados: [string, string]) => {
    (e.app.get(CONFIG) as { keyloopHoy?: string } & Config).keyloopHoy = hoy;
    const ok = async (r: PromiseLike<{ status: number; body: unknown }>) => {
      const x = await r;
      expect([x.status < 300, x.status < 300 ? null : x.body]).toEqual([true, null]);
      return x.body as never;
    };
    type Tags = { numero: string; estadoCobranza: string; suspendeEl?: string | null }[];
    const par = (xs: { numero: string }[], campo: string) => [UNO, DOS].map((n) => (xs.find((x) => x.numero === n) as Record<string, unknown> | undefined)?.[campo]);
    const ficha: { tags: Tags; casa: { estadoCobranza: string } | null } = await ok(admin.get(`${V}/titulares/${maria()}`));
    const propuesta: { renglones: { numero: string }[] } = await ok(admin.get(`${V}/cobro/propuesta?titularId=${maria()}`));
    const buscar = async (q: string) => ((await ok(admin.get(`${V}/busqueda?${q}`))) as { resultados: { titularNombre: string; tagsEnSuspender: number; tagsMorosos: number }[] }).resultados.find((x) => x.titularNombre === 'María Ejemplo');
    const listar = async (q: string) => ((await ok(admin.get(`${V}/titulares?tamano=50&${q}`))) as { items: { id: string; tagsMorosos: number; estado: string }[] }).items.find((x) => x.id === maria());
    const carga: { entran: { numero: string }[] } = await ok(admin.post(`${V}/cargas/vista-previa`));
    const inicio: { tags: Tags } = await ok(e.api(token).get(`${V}/residente/inicio`));
    const adeudo: { conceptos: { numero: string | null; estadoCobranza: string; ultimoDiaPago: string | null }[] } = await ok(e.api(token).get(`${V}/residente/adeudo`));
    const detalle: { estadoCobranza: string } = await ok(e.api(token).get(`${V}/residente/tags/${e.ids.tags[`norte:${UNO}`]}`));
    const pagar: { renglones: { numero: string | null; estadoCobranza: string; fechaLimite: string | null }[] } = await ok(e.api(token).get(`${V}/residente/pagos/a-pagar`));
    const padres: { afecta: { tags: number } } = await ok(admin.get(`${V}/configuracion/acceso-padres`));
    const libro = new ExcelJS.Workbook();
    libro.addWorksheet('Titulares').addRows([['clave_externa', 'tipo', 'nombre', 'celular', 'calle', 'edificio', 'interior', 'tenencia'], ['C-1', 'residente', 'Calendario Demo', '8710000398', 'Calle Uno', 'Torre B', '204', 'propietario']]);
    libro.addWorksheet('Tags').addRows([['numero', 'titular', 'pagado_hasta', 'estatus'], ['30000201', 'C-1', importados[0], ''], ['30000202', 'C-1', importados[1], '']]);
    const importacion: { errores: unknown[]; tags: { numero: string; estadoKeyloop: string }[] } = await ok(admin.enviarArchivo(`${V}/importaciones`, Buffer.from(await libro.xlsx.writeBuffer()), `cal-${hoy}-${importados[0]}.xlsx`));
    expect(importacion.errores).toEqual([]);
    const busca = await buscar('q=ejemplo');
    return {
      ficha: par(ficha.tags, 'estadoCobranza'), casa: ficha.casa?.estadoCobranza, caja: par(propuesta.renglones, 'estadoActual'),
      busqueda: [busca?.tagsEnSuspender, busca?.tagsMorosos], filtroMoroso: (await buscar('q=ejemplo&estado=moroso')) !== undefined,
      lista: [(await listar(''))?.tagsMorosos, (await listar(''))?.estado], listaMoroso: (await listar('estado=moroso')) !== undefined,
      carga: [UNO, DOS].map((n) => carga.entran.some((x) => x.numero === n)),
      portal: par(inicio.tags, 'estadoCobranza'), suspendeEl: par(inicio.tags, 'suspendeEl'),
      adeudo: adeudo.conceptos.map((c) => [c.numero, c.estadoCobranza, c.ultimoDiaPago]),
      importacion: importacion.tags.map((t) => t.estadoKeyloop),
      detalle: detalle.estadoCobranza, pagar: pagar.renglones.map((c) => [c.numero, c.estadoCobranza, c.fechaLimite]), padres: padres.afecta.tags,
    };
  };
  const dentro = { busqueda: [1, 0], filtroMoroso: true, lista: [1, 'moroso'], listaMoroso: true, carga: [true, false] };

  it('por TAG: el sábado 27 de febrero el que debe solo febrero sigue dentro en todas; el lunes 1 de marzo sale en todas', async () => {
    const pagados: [string, string] = ['2027-01', '2026-12'];
    const estados = ['MOROSO', 'SUSPENDER'];
    expect(await todas('2027-02-27', pagados)).toMatchObject({
      ...dentro, ficha: estados, caja: estados, portal: estados, importacion: estados, suspendeEl: ['2027-03-01', null],
      adeudo: expect.arrayContaining([[UNO, 'MOROSO', '2027-02-27'], [DOS, 'SUSPENDER', null]]),
      detalle: 'MOROSO', pagar: expect.arrayContaining([[UNO, 'MOROSO', '2027-02-27'], [DOS, 'SUSPENDER', null]]), padres: 1,
    });
    // El domingo aún hay servicio, pero ya no hay día con la oficina abierta.
    expect(await todas('2027-02-28', pagados)).toMatchObject({ ...dentro, ficha: estados, portal: estados, adeudo: expect.arrayContaining([[UNO, 'MOROSO', null]]) });
    const fuera = ['SUSPENDER', 'SUSPENDER'];
    expect(await todas('2027-03-01', pagados)).toMatchObject({ busqueda: [2, 1], lista: [2, 'moroso'], carga: [false, false], ficha: fuera, caja: fuera, portal: fuera, importacion: fuera, detalle: 'SUSPENDER', padres: 0 });
  });

  it('con un solo TAG que debe febrero, ni el filtro de la búsqueda ni el de la lista lo dan por moroso antes del corte', async () => {
    await e.admin.query("UPDATE tags SET pagado_hasta = '2027-01-01' WHERE numero = $1", [DOS]);
    expect(await todas('2027-02-27', ['2027-01', '2027-01'])).toMatchObject({ busqueda: [0, 0], filtroMoroso: false, lista: [0, 'al_corriente'], listaMoroso: false, carga: [true, true] });
    expect(await todas('2027-03-01', ['2027-01', '2027-01'])).toMatchObject({ busqueda: [2, 0], filtroMoroso: true, lista: [2, 'moroso'], listaMoroso: true, carga: [false, false] });
  });

  it('el ticket y su detalle dicen el estado con el corte recorrido', async () => {
    (e.app.get(CONFIG) as { keyloopHoy?: string } & Config).keyloopHoy = '2027-02-27';
    const borrador = { titularId: maria(), metodo: 'efectivo', renglones: [{ tagId: e.ids.tags[`norte:${DOS}`], esquema: 'mensual', meses: 1 }] };
    const total = (await admin.post(`${V}/cobro/vista-previa`, borrador)).body.totalCentavos;
    const t = await admin.post(`${V}/tickets`, await conDesde(admin, { ...borrador, totalEsperadoCentavos: total })).set('Idempotency-Key', 'cal-1');
    expect(t.status).toBe(201);
    const estados = (b: { tags: { estadoActual: string; pagadoHastaNuevo: string }[] }) => b.tags.map((x) => [x.estadoActual, x.pagadoHastaNuevo]);
    expect([estados(t.body), estados((await admin.get(`${V}/tickets/${t.body.id}`)).body)]).toEqual([[['MOROSO', '2027-02']], [['MOROSO', '2027-02']]]);
    await e.admin.query("UPDATE tags SET pagado_hasta = '2027-01-01' WHERE numero = $1", [DOS]);
  });

  it('por casa: lo mismo con la cuota de la casa', async () => {
    (e.app.get(CONFIG) as { keyloopHoy?: string } & Config).keyloopHoy = '2027-02-27';
    const t = await admin.post(`${V}/tarifas`, { mensualResidente: 9000, mensualProveedor: 11500, mensualPersonalEspecial: 0, cicloEscolar: 20000, nuevoTag: 20000, reposicion: 15000, portaTag: 3000, ivaBp: 1600, mensualUnidad: 25000 });
    expect(t.status).toBe(201);
    await configurar(admin, { modalidadCobro: 'por_unidad' });
    const pagados: [string, string] = ['2027-01', '2027-01'];
    expect(await todas('2027-02-27', pagados)).toMatchObject({
      casa: 'MOROSO', ficha: ['MOROSO', 'MOROSO'], busqueda: [0, 0], filtroMoroso: false, lista: [0, 'al_corriente'], listaMoroso: false, carga: [true, true], portal: ['MOROSO', 'MOROSO'],
      adeudo: [[null, 'MOROSO', '2027-02-27']],
    });
    expect(await todas('2027-03-01', pagados)).toMatchObject({
      casa: 'SUSPENDER', ficha: ['SUSPENDER', 'SUSPENDER'], busqueda: [2, 0], lista: [2, 'moroso'], carga: [false, false], portal: ['SUSPENDER', 'SUSPENDER'],
    });
  });
});

describe('guardar el calendario', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  let db: Client;
  let ds: DataSource;
  const admin = () => e.api('admin.demo');
  const hoy = (dia: string) => void ((e.app.get(CONFIG) as { keyloopHoy?: string } & Config).keyloopHoy = dia);
  const leer = async (anio = 2027) => (await admin().get(`${RUTA}?anio=${anio}`)).body;
  const previa = (b: object) => admin().post(`${RUTA}/vista-previa`, { agregar: [], quitar: [], ...b });
  /** Vista previa y guardar, como la web. */
  const guardar = async (b: { agregar?: { fecha: string; tipo?: string; motivo?: string | null }[]; quitar?: string[]; activar?: boolean; notas?: string | null }) => {
    const { notas, ...cambio } = { agregar: [], quitar: [], versionVista: (await leer()).version as number, ...b };
    const v = await previa(cambio);
    expect([v.status, v.status === 200 ? null : v.body]).toEqual([200, null]);
    const cuerpo = { ...cambio, cambiosVistos: v.body.cambios.map((c: { periodo: string; corte: string }) => ({ periodo: c.periodo, corte: c.corte })), ...(notas === undefined ? {} : { notas }) };
    return { cuerpo, vista: v.body, r: await admin().put(`${RUTA}?anio=2027`, cuerpo) };
  };
  const bitacora = async () => (await db.query("SELECT antes, despues FROM bitacora WHERE accion = 'cambiar_calendario' ORDER BY id")).rows;
  const estadoDe = async (numero: string) => (await admin().get(`${V}/titulares/${e.ids.titulares.maria}`)).body.tags.find((t: { numero: string }) => t.numero === numero).estadoCobranza as string;

  beforeEach(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte'], { hoy: '2027-02-20' });
    db = new Client({ connectionString: e.base.urlAdmin });
    await db.connect();
    ds = crearDs(e.base.urlApp, 2);
    await ds.initialize();
    await configurar(admin(), REGLAS);
  });
  afterEach(async () => {
    await ds.destroy();
    await db.end();
    await e.cerrar();
  });

  it('sin nada guardado: versión 0, los 12 cortes fijos y la configuración sin calendario; marcar días sin activar no mueve ningún corte', async () => {
    const b = await leer();
    expect(b).toMatchObject({ version: 0, aplicaDesde: null, hoy: '2027-02-20', anio: 2027, notas: null, dias: [] });
    expect(b.mesAnterior).toMatchObject({ periodo: '2026-12', corte: '2026-12-26', editable: false });
    expect(b.meses).toHaveLength(12);
    expect(b.meses[1]).toEqual({ periodo: '2027-02', inicio: '2027-02-15', corteBase: '2027-02-26', corte: '2027-02-26', ultimoDiaPago: '2027-02-25', recorrido: 0, editable: true });
    const conf = async () => (await e.api('caja.norte').get(`${V}/configuracion`)).body;
    expect(await conf()).toMatchObject({ corteDelPeriodo: '2027-02-26', ultimoDiaPago: '2027-02-25', calendarioActivo: false });
    expect((await admin().get(RUTA)).body.anio).toBe(2027);
    expect((await admin().get(`${RUTA}?anio=1999`)).status).toBe(400);

    const { r, vista } = await guardar({ agregar: [{ fecha: '2027-03-29', motivo: '  Puente   de prueba ' }] });
    expect([r.status, vista.cambios, r.body.version, r.body.aplicaDesde]).toEqual([200, [], 1, null]);
    expect(r.body.dias).toEqual([{ id: expect.any(String), fecha: '2027-03-29', tipo: 'inhabil', motivo: 'Puente de prueba', editable: true }]);
    expect(mes(r.body, '2027-03').corte).toBe('2027-03-26');
    expect((await conf()).calendarioActivo).toBe(false);
  });

  it('activar: desde el primer periodo cuyo corte no ha llegado; cuenta a quienes deben; la configuración y la bitácora lo dicen', async () => {
    await db.query("UPDATE tags SET pagado_hasta = '2028-12-01' WHERE privada_id = $1 AND pagado_hasta IS NOT NULL", [e.ids.privadas.norte]);
    await db.query("UPDATE tags SET pagado_hasta = '2027-01-01' WHERE numero IN ('10000001', '10000002')");
    const { r, vista } = await guardar({ activar: true, agregar: [{ fecha: '2027-03-29' }], notas: 'Oficina de lunes a sábado\n\n  Domingo cerrado ' });
    expect(vista.aplicaDesde).toBe('2027-02');
    expect(vista.cambios.slice(0, 2)).toEqual([
      { periodo: '2027-02', corteAntes: '2027-02-26', corte: '2027-03-01', ultimoDiaPagoAntes: '2027-02-25', ultimoDiaPago: '2027-02-27', cuentas: 2 },
      { periodo: '2027-03', corteAntes: '2027-03-26', corte: '2027-03-30', ultimoDiaPagoAntes: '2027-03-25', ultimoDiaPago: '2027-03-27', cuentas: 0 },
    ]);
    expect(vista.cuentas).toBe(2);
    expect(r.body).toMatchObject({ version: 1, aplicaDesde: '2027-02', notas: 'Oficina de lunes a sábado\nDomingo cerrado' });
    expect([mes(r.body, '2027-01').corte, mes(r.body, '2027-02').recorrido, mes(r.body, '2027-06').corte]).toEqual(['2027-01-26', 3, '2027-06-28']);
    expect((await e.api('caja.norte').get(`${V}/configuracion`)).body).toMatchObject({ corteDelPeriodo: '2027-03-01', ultimoDiaPago: '2027-02-27', calendarioActivo: true });
    const [b, ...mas] = await bitacora();
    expect(mas).toEqual([]);
    expect(b.antes).toMatchObject({ aplicaDesde: null, notas: null });
    expect(b.despues).toMatchObject({ aplicaDesde: '2027-02', agregados: [{ fecha: '2027-03-29', tipo: 'inhabil', motivo: null }], quitados: [] });
    expect(b.despues.cortes[0]).toEqual({ periodo: '2027-02', corte: '2027-03-01' });
  });

  it('en cobro por casa cuenta la casa una vez, no sus TAGs', async () => {
    await admin().post(`${V}/tarifas`, { mensualResidente: 9000, mensualProveedor: 11500, mensualPersonalEspecial: 0, cicloEscolar: 20000, nuevoTag: 20000, reposicion: 15000, portaTag: 3000, ivaBp: 1600, mensualUnidad: 25000 });
    await db.query("UPDATE tags SET pagado_hasta = '2028-12-01' WHERE privada_id = $1 AND pagado_hasta IS NOT NULL", [e.ids.privadas.norte]);
    await db.query("UPDATE tags SET pagado_hasta = '2027-01-01' WHERE numero IN ('10000001', '10000002')");
    await configurar(admin(), { modalidadCobro: 'por_unidad' });
    const v = await previa({ versionVista: 0, activar: true });
    expect([v.body.cambios[0].periodo, v.body.cuentas]).toEqual(['2027-02', 1]);
  });

  it('AC-8: el sábado 27 marcar el lunes 1 mueve el corte al 2 sin cambiar el estado de hoy; hoy y los días pasados dan 422', async () => {
    await db.query("UPDATE tags SET pagado_hasta = '2027-01-01' WHERE numero = '10000001'");
    await activar(db, e.ids.privadas.norte, ['2027-02-25']);
    hoy('2027-02-27');
    const antes = await estadoDe('10000001');
    const { r, vista } = await guardar({ agregar: [{ fecha: '2027-03-01' }] });
    expect([r.status, vista.cambios.map((c: Mes) => [c.periodo, c.corte])]).toEqual([200, [['2027-02', '2027-03-02']]]);
    expect([antes, await estadoDe('10000001')]).toEqual(['MOROSO', 'MOROSO']);
    const pasado = r.body.dias.find((d: { fecha: string }) => d.fecha === '2027-02-25');
    expect(pasado.editable).toBe(false);
    for (const cambio of [{ agregar: [{ fecha: '2027-02-27' }] }, { agregar: [{ fecha: '2027-02-26' }] }, { quitar: [pasado.id] }, { agregar: [{ fecha: '2029-03-01' }] }]) {
      const x = await previa({ versionVista: 2, ...cambio });
      expect([x.status, x.body.codigo]).toEqual([422, 'FECHA_NO_EDITABLE']);
    }
    hoy('2027-03-01');
    expect(await estadoDe('10000001')).toBe('MOROSO');
    hoy('2027-03-02');
    expect(await estadoDe('10000001')).toBe('SUSPENDER');
  });

  it('AC-9: ya en el corte, agregar o quitar días futuros no reactiva ni suspende a nadie', async () => {
    await db.query("UPDATE tags SET pagado_hasta = '2027-01-01' WHERE numero = '10000001'");
    await db.query("UPDATE tags SET pagado_hasta = '2027-02-01' WHERE numero = '10000002'");
    await activar(db, e.ids.privadas.norte, ['2027-03-29']);
    hoy('2027-03-01');
    const estados = async () => [await estadoDe('10000001'), await estadoDe('10000002')];
    const antes = await estados();
    expect(antes[0]).toBe('SUSPENDER');
    expect((await guardar({ agregar: [{ fecha: '2027-03-02' }, { fecha: '2027-03-03' }] })).vista.cambios).toEqual([]);
    expect(await estados()).toEqual(antes);
    const { r } = await guardar({ quitar: [(await leer()).dias.find((d: { fecha: string }) => d.fecha === '2027-03-29').id] });
    expect([r.status, mes(r.body, '2027-03').corte]).toEqual([200, '2027-03-29']);
    expect(await estados()).toEqual(antes);
  });

  it('AC-10: dos administradores a la vez: un 200 y un 409, una versión y una entrada en la bitácora (también en el primer guardado)', async () => {
    const otro = (await entrar(e.app, 'admin.demo')).api;
    await otro.put(`${V}/sesion/privada`, { privadaId: e.ids.privadas.norte });
    for (const [version, dias] of [[0, ['2027-04-01', '2027-04-05']], [1, ['2027-04-06', '2027-04-07']]] as [number, string[]][]) {
      await db.query('BEGIN');
      await db.query('SELECT 1 FROM privadas WHERE id = $1 FOR UPDATE', [e.ids.privadas.norte]);
      const pide = (api: Api, fecha: string) => Promise.resolve(api.put(RUTA, { versionVista: version, agregar: [{ fecha }], quitar: [], cambiosVistos: [] }));
      const dos = [pide(admin(), dias[0]), pide(otro, dias[1])];
      await esperarBloqueo(db, 2);
      await db.query('COMMIT');
      const rs = await Promise.all(dos);
      expect(rs.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(rs.find((r) => r.status === 409)?.body.codigo).toBe('CALENDARIO_CAMBIO');
      expect([(await leer()).version, (await leer()).dias.length, (await bitacora()).length]).toEqual([version + 1, version + 1, version + 1]);
    }
  });

  it('repetir la misma petición devuelve lo guardado sin escribir; otra distinta con esa versión da 409', async () => {
    const { r, cuerpo } = await guardar({ activar: true, agregar: [{ fecha: '2027-03-29', motivo: 'Puente' }], notas: 'Nota' });
    const otra = await admin().put(`${RUTA}?anio=2027`, cuerpo);
    expect([otra.status, otra.body]).toEqual([200, r.body]);
    expect(await bitacora()).toHaveLength(1);
    for (const cambio of [{ notas: 'Otra' }, { agregar: [{ fecha: '2027-03-30' }] }, { agregar: [{ fecha: '2027-03-29', motivo: 'Otro' }] }]) {
      expect((await admin().put(RUTA, { ...cuerpo, ...cambio })).status).toBe(409);
    }
    // sin cambios no escribe
    expect((await guardar({ activar: true, notas: 'Nota' })).r.body.version).toBe(1);
    expect(await bitacora()).toHaveLength(1);
  });

  it('si los cortes ya no son los que se vieron, 409: pasó la medianoche del corte entre la vista previa y guardar', async () => {
    hoy('2027-02-25');
    const cambio = { versionVista: 0, agregar: [], quitar: [], activar: true };
    const v = (await previa(cambio)).body;
    expect(v.aplicaDesde).toBe('2027-02');
    hoy('2027-02-26'); // el corte fijo de febrero ya llegó: activar aplica desde marzo
    const r = await admin().put(RUTA, { ...cambio, cambiosVistos: v.cambios.map((c: Mes) => ({ periodo: c.periodo, corte: c.corte })) });
    expect([r.status, r.body.codigo, (await leer()).version]).toEqual([409, 'CALENDARIO_CAMBIO', 0]);
  });

  it('un día se puede quitar y marcar en la misma petición; lo que no se puede guardar dice por qué', async () => {
    const { r } = await guardar({ agregar: [{ fecha: '2027-03-29', motivo: 'Uno' }] });
    const id = r.body.dias[0].id;
    const dos = await guardar({ quitar: [id], agregar: [{ fecha: '2027-03-29', motivo: 'Dos' }] });
    expect(dos.r.body.dias).toEqual([{ id: expect.any(String), fecha: '2027-03-29', tipo: 'inhabil', motivo: 'Dos', editable: true }]);
    const racha = Array.from({ length: 17 }, (_, i) => new Date(Date.UTC(2027, 4, 26 + i))).filter((d) => d.getUTCDay() !== 0).map((d) => ({ fecha: d.toISOString().slice(0, 10) }));
    const casos: [object, number, string][] = [
      [{ agregar: [{ fecha: '2027-03-28' }] }, 400, 'VALIDACION'], // domingo
      [{ agregar: [{ fecha: '2027-04-01', tipo: 'otro' }] }, 400, 'VALIDACION'],
      ...['2027-04-02', '2027-04-03', '2027-04-04'].map((fecha): [object, number, string] => [{ agregar: [{ fecha, tipo: 'posponer' }] }, 400, 'VALIDACION']), // viernes a domingo
      [{ agregar: [{ fecha: '2027-04-02' }, { fecha: '2027-04-03' }] }, 200, ''], // inhábil sí, en viernes y sábado
      [{ agregar: [{ fecha: '2027-04-01' }, { fecha: '2027-04-01' }] }, 400, 'VALIDACION'],
      [{ agregar: [{ fecha: '2027-02-30' }] }, 400, 'VALIDACION'],
      [{ quitar: [id] }, 400, 'VALIDACION'], // ya se quitó
      [{ agregar: racha }, 422, 'CORTE_MUY_TARDE'],
      [{ versionVista: 1 }, 409, 'CALENDARIO_CAMBIO'],
    ];
    for (const [cambio, estado, codigo] of casos) {
      const x = await previa({ versionVista: 2, ...cambio });
      expect([cambio, x.status, x.body.codigo ?? '']).toEqual([cambio, estado, codigo]);
    }
    const notas = await admin().put(RUTA, { versionVista: 2, agregar: [], quitar: [], cambiosVistos: [], notas: 'a\n'.repeat(9) });
    expect([notas.status, notas.body.codigo]).toEqual([400, 'VALIDACION']);
  });

  it('el ejemplo del dueño: posponer el jueves 26 de agosto pasa el corte al lunes 30; el sábado 28 es el último día para pagar', async () => {
    await activar(db, e.ids.privadas.norte);
    const agosto = async () => { const m = mes(await leer(), '2027-08'); return [m.corte, m.ultimoDiaPago]; };
    expect(await agosto()).toEqual(['2027-08-26', '2027-08-25']);
    const { vista } = await guardar({ agregar: [{ fecha: '2027-08-26', tipo: 'posponer', motivo: 'Corte pospuesto' }] });
    expect(vista.cambios).toEqual([{ periodo: '2027-08', corteAntes: '2027-08-26', corte: '2027-08-30', ultimoDiaPagoAntes: '2027-08-25', ultimoDiaPago: '2027-08-28', cuentas: 0 }]);
    expect(await agosto()).toEqual(['2027-08-30', '2027-08-28']);

    // Cambiar el tipo: solo se vuelve a marcar, en un guardado; conserva el motivo y deja la historia.
    const inhabil = await guardar({ agregar: [{ fecha: '2027-08-26', tipo: 'inhabil' }] });
    expect([inhabil.vista.cambios, await agosto()]).toEqual([[], ['2027-08-30', '2027-08-28']]);
    expect(inhabil.r.body.dias).toEqual([{ id: expect.any(String), fecha: '2027-08-26', tipo: 'inhabil', motivo: 'Corte pospuesto', editable: true }]);
    expect((await db.query('SELECT tipo, retirado_en IS NULL AS vigente FROM calendario_dias WHERE fecha = $1 ORDER BY creado_en', ['2027-08-26'])).rows).toEqual([{ tipo: 'posponer', vigente: false }, { tipo: 'inhabil', vigente: true }]);
    const repetida = await admin().put(`${RUTA}?anio=2027`, inhabil.cuerpo);
    expect([repetida.status, repetida.body]).toEqual([200, inhabil.r.body]);

    // Los tipos difieren en el sábado: cerrado, se paga hasta el viernes, y el corte no se mueve.
    const sabado = await guardar({ agregar: [{ fecha: '2027-08-28', tipo: 'inhabil' }] });
    expect(sabado.vista.cambios).toEqual([{ periodo: '2027-08', corteAntes: '2027-08-30', corte: '2027-08-30', ultimoDiaPagoAntes: '2027-08-28', ultimoDiaPago: '2027-08-27', cuentas: 0 }]);
    // Y el lunes 30: los dos pasan el corte al martes, pero solo pospuesto se paga ese lunes.
    await guardar({ agregar: [{ fecha: '2027-08-30', tipo: 'inhabil' }] });
    expect(await agosto()).toEqual(['2027-08-31', '2027-08-27']);
    await guardar({ agregar: [{ fecha: '2027-08-30', tipo: 'posponer' }] });
    expect(await agosto()).toEqual(['2027-08-31', '2027-08-30']);
    // Marcar otra vez lo mismo no escribe.
    const { version } = await leer();
    expect((await guardar({ agregar: [{ fecha: '2027-08-30', tipo: 'posponer' }] })).r.body.version).toBe(version);
  });

  it('el año completo en un solo guardado y sin activar: los cortes siguen fijos hasta activarlo', async () => {
    hoy('2026-12-20');
    // Todos los jueves pospuestos y todos los sábados cerrados, con el motivo más largo.
    const agregar = Array.from({ length: 365 }, (_, i) => new Date(Date.UTC(2027, 0, 1 + i))).filter((d) => [4, 6].includes(d.getUTCDay()))
      .map((d) => ({ fecha: d.toISOString().slice(0, 10), tipo: d.getUTCDay() === 4 ? 'posponer' : 'inhabil', motivo: 'ñ'.repeat(60) }));
    expect(agregar).toHaveLength(104);
    const { r } = await guardar({ agregar });
    expect([r.status, r.body.version, r.body.dias.length, r.body.aplicaDesde]).toEqual([200, 1, 104, null]);
    expect(r.body.meses.every((m: Mes) => m.corte === m.corteBase)).toBe(true);
    const activo = (await guardar({ activar: true })).r.body;
    expect([activo.version, activo.aplicaDesde, mes(activo, '2027-08').corte, mes(activo, '2027-08').ultimoDiaPago]).toEqual([2, '2026-12', '2027-08-30', '2027-08-27']);
  });

  it('cambiar D o N no puede dejar un corte más de 14 días tarde', async () => {
    // Cerrado del lunes 31-may al sábado 12-jun: con N = 10 el corte es el miércoles 26-may; con N = 13 (sábado 29) sería el 14-jun, 16 días después.
    const racha = Array.from({ length: 13 }, (_, i) => new Date(Date.UTC(2027, 4, 31 + i))).filter((d) => d.getUTCDay() !== 0).map((d) => ({ fecha: d.toISOString().slice(0, 10) }));
    expect(mes((await guardar({ activar: true, agregar: racha })).r.body, '2027-05').corte).toBe('2027-05-26');
    const r = await admin().patch(`${V}/configuracion`, { diasParaPagar: 13 });
    expect([r.status, r.body.codigo, r.body.detalles]).toEqual([422, 'CORTE_MUY_TARDE', { periodo: '2027-05', corteBase: '2027-05-29', corte: '2027-06-14' }]);
    expect((await admin().get(`${V}/configuracion`)).body.diasParaPagar).toBe(10);
    await configurar(admin(), { diasParaPagar: 9 });
  });

  it('AC-11: cada privada tiene el suyo; el supervisor y el cajero leen pero no escriben (403 y, en la base, 42501)', async () => {
    const sur = e.ids.privadas.sur;
    await activar(db, sur, ['2027-04-01', '2027-02-01']);
    await guardar({ activar: true, agregar: [{ fecha: '2027-03-29' }] });
    expect((await db.query('SELECT version, (SELECT count(*)::int FROM calendario_dias WHERE privada_id = $1) AS dias FROM calendarios_cobro WHERE privada_id = $1', [sur])).rows).toEqual([{ version: 1, dias: 2 }]);
    expect((await leer()).dias.map((d: { fecha: string }) => d.fecha)).toEqual(['2027-03-29']);
    // Copiar de otra privada: se leen sus días; la activa no sale.
    const otras = await admin().get(`${RUTA}/otras-privadas?anio=2027`);
    expect(otras.body).toEqual([{ privadaId: sur, nombre: expect.any(String), dias: [{ fecha: '2027-02-01', tipo: 'inhabil', motivo: null }, { fecha: '2027-04-01', tipo: 'inhabil', motivo: null }] }]);
    expect((await admin().get(`${RUTA}/otras-privadas?anio=2028`)).body).toEqual([]);

    const cambio = { versionVista: 1, agregar: [], quitar: [] };
    for (const u of ['super.norte', 'caja.norte']) {
      expect((await e.api(u).get(RUTA)).status).toBe(200);
      expect([(await e.api(u).put(RUTA, { ...cambio, cambiosVistos: [] })).status, (await e.api(u).post(`${RUTA}/vista-previa`, cambio)).status, (await e.api(u).get(`${RUTA}/otras-privadas`)).status]).toEqual([403, 403, 403]);
    }
    const norte = e.ids.privadas.norte;
    const empresaId = e.ids.empresas.innovaccess;
    for (const rol of ['supervisor', 'cajero']) {
      const ctx = { empresaId, privadas: [norte], privadaId: norte, rol } as never;
      for (const sql of [
        'UPDATE calendarios_cobro SET version = 9', "UPDATE calendario_dias SET actualizado_en = now()",
        `INSERT INTO calendario_dias (empresa_id, privada_id, fecha) VALUES ('${empresaId}', '${norte}', '2027-05-03')`,
      ]) await expect(probar(ds, ctx, (m) => m.query(sql))).rejects.toMatchObject({ driverError: { code: '42501' } });
    }
    // Ni el administrador cambia la fecha de un día ni borra: solo lo retira.
    const ctx = { empresaId, privadas: [norte], privadaId: norte, rol: 'administrador' } as never;
    for (const sql of ["UPDATE calendario_dias SET fecha = '2027-05-03'", 'DELETE FROM calendario_dias', 'DELETE FROM calendarios_cobro']) {
      await expect(probar(ds, ctx, (m) => m.query(sql))).rejects.toMatchObject({ driverError: { code: '42501' } });
    }
  });

  it('una privada nueva que copia la configuración recibe desde cuándo aplica y los días de hoy en adelante, sin las notas', async () => {
    // La copia es SQL: usa el reloj de la base, no KEYLOOP_HOY.
    const [{ ayer, manana }] = (await db.query("SELECT to_char((now() AT TIME ZONE zona_horaria)::date - 7, 'YYYY-MM-DD') AS ayer, to_char((now() AT TIME ZONE zona_horaria)::date + 7, 'YYYY-MM-DD') AS manana FROM privadas WHERE id = $1", [e.ids.privadas.norte])).rows;
    // De viernes a domingo no se puede posponer: el lunes siguiente.
    const habil = (f: string): string => ([0, 5, 6].includes(new Date(`${f}T00:00:00Z`).getUTCDay()) ? habil(new Date(Date.parse(f) + 86_400_000).toISOString().slice(0, 10)) : f);
    await activar(db, e.ids.privadas.norte, [habil(ayer), habil(manana)]);
    await db.query("UPDATE calendario_dias SET tipo = 'posponer'");
    await db.query("UPDATE calendarios_cobro SET notas = 'Nota de Norte', version = 5");
    const r = await admin().post(`${V}/privadas`, { nombre: 'Copia Demo', organizacionCarga: 'COPIA', zonaHoraria: 'America/Monterrey', folioInicial: 1, modalidadCobro: 'por_tag', copiarConfiguracionDe: e.ids.privadas.norte });
    expect(r.status).toBe(201);
    const copia = (await db.query("SELECT aplica_desde::text, version, notas, (SELECT array_agg(d.fecha || ' ' || d.tipo) FROM calendario_dias d WHERE d.privada_id = c.privada_id) AS dias FROM calendarios_cobro c WHERE privada_id = $1", [r.body.id])).rows;
    expect(copia).toEqual([{ aplica_desde: '2027-01-01', version: 1, notas: null, dias: [`${habil(manana)} posponer`] }]);
  });
});
