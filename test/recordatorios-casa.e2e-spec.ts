import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Client } from 'pg';
import { configurarApp } from '../src/app';
import { AppModule } from '../src/app.module';
import { ENVIADOR_AVISO, type Aviso, type ResultadoAviso } from '../src/modulos/recordatorios/enviador-aviso';
import { pesosAviso } from '../src/modulos/recordatorios/formato';
import { RecordatoriosJob } from '../src/modulos/recordatorios/recordatorios.job';
import { baseAislada, entrar, idsF1, ORIGEN } from './arnes';

const V = '/api/v1';
const CUOTA = 25000;
/** 9:00 en Monterrey (UTC−6) del 30-dic-2026. */
const A_LAS_9 = new Date(Date.UTC(2026, 11, 30, 15));
type Resultados = Exclude<Awaited<ReturnType<RecordatoriosJob['correr']>>, string>;

/**
 * Spec 021, T-3b (decisión del Chief): en cobro por casa, UN aviso por casa y por periodo/tipo, incluidas las casas sin TAGs. Demo Norte por
 * casa con D = 1, N = 0, gracia 1; hoy 30-dic-2026:
 * - UNO-A-101 (María), pagada hasta nov: aviso 2 a María.
 * - UNO-B-204 (José, el más antiguo, y Ana), pagada hasta dic: aviso 1 a José, UNO solo aunque los dos acepten.
 * - UNO-C-1 (sin TAGs, "Casa Sin Tags"), pagada hasta dic: aviso 1.
 * - Jardines (proveedor, por TAG, sin consentimiento): "no aceptan".
 */
describe('recordatorios por casa (spec 021, T-3b)', () => {
  let base: Awaited<ReturnType<typeof baseAislada>>;
  let app: INestApplication;
  let admin: Client;
  let job: RecordatoriosJob;
  let api: Awaited<ReturnType<typeof entrar>>['api'];
  const ids = () => idsF1();
  const llamadas: Aviso[] = [];
  const paraCelular = new Map<string, ResultadoAviso>();
  const casas: Record<string, string> = {};
  let sinTags = '';
  const correr = async () => (await job.correr({ ahora: A_LAS_9, pausaMs: 0 })) as Resultados;
  const envios = async () =>
    (await admin.query("SELECT u.clave, e.titular_id, e.tipo, to_char(e.periodo, 'YYYY-MM') AS periodo, e.estado, e.intentos FROM recordatorios_envios e LEFT JOIN unidades u ON u.id = e.unidad_id ORDER BY u.clave NULLS LAST, e.tipo")).rows;
  const aceptar = (titularId: string, acepta = true) =>
    admin.query(
      `INSERT INTO avisos_whatsapp (empresa_id, privada_id, titular_id, celular, acepta, origen) SELECT empresa_id, privada_id, id, celular, $2, 'caja' FROM titulares WHERE id = $1
       ON CONFLICT (titular_id) DO UPDATE SET acepta = EXCLUDED.acepta, actualizado_en = now()`,
      [titularId, acepta],
    );

  beforeAll(async () => {
    base = await baseAislada();
    Object.assign(process.env, { APP_ENV: 'test', DATABASE_URL: base.urlApp, DATABASE_URL_MIGRACIONES: base.urlApp, APP_ORIGEN: ORIGEN, KEYLOOP_HOY: '2026-12-30', RECORDATORIOS_MODO: 'registro' });
    delete process.env.RESIDENTES_HABILITADO;
    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ENVIADOR_AVISO)
      .useValue(async (x: Aviso): Promise<ResultadoAviso> => {
        llamadas.push(x);
        const propia = paraCelular.get(x.celular);
        paraCelular.delete(x.celular);
        return propia ?? { ok: true, wamid: `wamid.${llamadas.length}` };
      })
      .compile();
    app = mod.createNestApplication({ logger: process.env.TEST_LOG ? ['error'] : false });
    configurarApp(app);
    await app.init();
    job = app.get(RecordatoriosJob);
    admin = new Client({ connectionString: base.urlAdmin });
    await admin.connect();
    const { privadas, titulares } = ids();
    api = (await entrar(app, 'admin.demo')).api;
    await api.put(`${V}/sesion/privada`, { privadaId: privadas.norte });
    const tarifa = await api.post(`${V}/tarifas`, {
      mensualResidente: 9000, mensualProveedor: 11500, mensualPersonalEspecial: 0, cicloEscolar: 20000, nuevoTag: 20000, reposicion: 15000, portaTag: 3000,
      anualidadMesesCobrados: 12, ivaBp: 1600, mensualUnidad: CUOTA,
    });
    expect(tarifa.status).toBe(201);
    expect((await api.patch(`${V}/configuracion`, { modalidadCobro: 'por_unidad' })).status).toBe(200);
    await admin.query('UPDATE privadas SET recordatorios_activos = true, aviso_plazo_activo = true, dia_inicio_periodo = 1, dias_para_pagar = 0, meses_gracia = 1, dias_aviso = 7 WHERE id = $1', [privadas.norte]);
    for (const f of (await admin.query('SELECT id, clave FROM unidades WHERE privada_id = $1', [privadas.norte])).rows) casas[f.clave] = f.id;
    // Casas pagadas (y sus TAGs cubiertos, que son su espejo).
    const pagar = async (unidad: string, hasta: string) => {
      await admin.query('UPDATE unidades SET pagado_hasta = $2 WHERE id = $1', [unidad, hasta]);
      await admin.query("UPDATE tags SET pagado_hasta = $2 WHERE titular_id IN (SELECT id FROM titulares WHERE unidad_id = $1 AND tipo = 'residente' AND estado = 'activo') AND NOT sin_cobro AND estado_admin <> 'cancelado'", [unidad, hasta]);
    };
    await pagar(casas['UNO-A-101'], '2026-11-01');
    await pagar(casas['UNO-B-204'], '2026-12-01');
    // José es el más antiguo de su casa; los dos con celular real y los dos aceptan.
    await admin.query("UPDATE titulares SET celular = '8710000003', creado_en = '2026-03-01' WHERE id = $1", [titulares.ana]);
    await admin.query("UPDATE titulares SET celular = '8710000004', creado_en = '2025-03-01' WHERE id = $1", [titulares.jose]);
    // Una casa sin TAGs.
    const c = await admin.query(
      `INSERT INTO unidades (empresa_id, privada_id, calle_id, edificio, interior, clave, pagado_hasta)
       SELECT empresa_id, privada_id, calle_id, 'C', '1', 'UNO-C-1', '2026-12-01' FROM unidades WHERE id = $1 RETURNING id`,
      [casas['UNO-A-101']],
    );
    casas['UNO-C-1'] = c.rows[0].id;
    sinTags = (await admin.query(
      `INSERT INTO titulares (empresa_id, privada_id, tipo, nombre, busqueda, unidad_id, celular) SELECT empresa_id, privada_id, 'residente', 'Casa Sin Tags', 'casa sin tags', $2, '8710000008'
       FROM titulares WHERE id = $1 RETURNING id`,
      [titulares.maria, casas['UNO-C-1']],
    )).rows[0].id;
    for (const t of [titulares.maria, titulares.ana, titulares.jose, sinTags]) await aceptar(t);
  });
  afterAll(async () => {
    delete process.env.RECORDATORIOS_MODO;
    await admin?.end();
    await app?.close();
    await base?.destruir();
  });
  beforeEach(() => {
    llamadas.length = 0;
    paraCelular.clear();
  });

  it('un aviso por casa (también sin TAGs), al titular más antiguo; total = la cuota de la casa una vez; el resumen cuenta por aviso', async () => {
    paraCelular.set('8710000004', { ok: false, motivo: 'http', estado: 400, metaCodigo: 131026 }); // José: se reintenta en la siguiente hora
    const [r] = await correr();
    expect(r).toMatchObject({ resultado: 'pendiente', enviados: 2, fallidos: 1, sinCelular: 0, noAceptan: 1 });
    expect(llamadas.map((x) => [x.celular, x.tipo]).sort()).toEqual([['8710000001', 'plazo'], ['8710000004', 'vence'], ['8710000008', 'vence']]);
    const { titulares } = ids();
    expect(await envios()).toEqual([
      { clave: 'UNO-A-101', titular_id: titulares.maria, tipo: 'plazo', periodo: '2026-12', estado: 'enviado', intentos: 1 },
      { clave: 'UNO-B-204', titular_id: titulares.jose, tipo: 'vence', periodo: '2027-01', estado: 'fallido', intentos: 1 },
      { clave: 'UNO-C-1', titular_id: sinTags, tipo: 'vence', periodo: '2027-01', estado: 'enviado', intentos: 1 },
    ]);
    // La cuota de la casa, una sola vez (sin el TAG de José, que la casa cubre), con la cuenta de la caja.
    const cuota = await api.post(`${V}/cobro/vista-previa`, { titularId: titulares.jose, renglones: [], cuotaCasa: { desde: '2027-01', meses: 1 }, metodo: 'efectivo' });
    expect(cuota.status).toBe(200);
    const jose = llamadas.find((x) => x.celular === '8710000004') as Aviso;
    expect(jose.parametros).toEqual(['Demo Norte', '1 ene 2027', '1 feb 2027', pesosAviso(cuota.body.totalCentavos)]);
    const resumen = (await api.get(`${V}/recordatorios/resumen`)).body;
    expect(resumen).toMatchObject({ enviados: 2, fallidos: 1, noAceptan: 1, sinCelular: 0 });
    expect(resumen.pendientes).toEqual([expect.objectContaining({ casa: 'UNO-B-204', tipo: 'vence', estado: 'fallido', seReintenta: true })]);
  });

  it('el reintento va a otro titular de la casa si el primero ya no acepta: la misma fila, nunca un segundo aviso de la casa', async () => {
    const { titulares } = ids();
    await aceptar(titulares.jose, false);
    const [r] = await correr();
    expect(r).toMatchObject({ resultado: 'terminada', enviados: 1 });
    expect(llamadas.map((x) => x.celular)).toEqual(['8710000003']);
    const casaB = (await envios()).filter((f) => f.clave === 'UNO-B-204');
    expect(casaB).toEqual([{ clave: 'UNO-B-204', titular_id: titulares.ana, tipo: 'vence', periodo: '2027-01', estado: 'enviado', intentos: 2 }]);
  });

  it('otra corrida con José otra vez como destinatario no manda nada: la casa ya recibió su aviso del periodo', async () => {
    await aceptar(ids().titulares.jose, true);
    await admin.query('UPDATE recordatorios_envios SET corrida_id = NULL');
    await admin.query('DELETE FROM recordatorios_corridas');
    const [r] = await correr();
    expect(r).toMatchObject({ resultado: 'terminada', enviados: 0 });
    expect(llamadas).toEqual([]);
    expect((await envios()).filter((f) => f.clave === 'UNO-B-204')).toHaveLength(1);
  });

  it('la llave de la casa está en la base: un segundo aviso de la misma casa, periodo y tipo choca aunque sea otro titular', async () => {
    const { titulares, privadas, empresas } = ids();
    await expect(
      admin.query(
        `INSERT INTO recordatorios_envios (empresa_id, privada_id, titular_id, unidad_id, tipo, periodo, celular, estado, intentos) VALUES ($1, $2, $3, $4, 'vence', '2027-01-01', '8710000004', 'incierto', 1)`,
        [empresas.innovaccess, privadas.norte, titulares.jose, casas['UNO-B-204']],
      ),
    ).rejects.toMatchObject({ code: '23505', constraint: 'recordatorios_envios_casa_uq' });
  });
});
