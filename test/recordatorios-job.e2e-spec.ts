import { Logger, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Client } from 'pg';
import { configurarApp } from '../src/app';
import { AppModule } from '../src/app.module';
import { LLAVE_CANDADO_RECORDATORIOS } from '../src/db/tarea';
import { ENVIADOR_AVISO, type Aviso, type ResultadoAviso } from '../src/modulos/recordatorios/enviador-aviso';
import { RecordatoriosJob } from '../src/modulos/recordatorios/recordatorios.job';
import { appHttp, baseAislada, entrar, idsF1, ORIGEN } from './arnes';

const V = '/api/v1';
/** Hora local de Monterrey (UTC−6) del 30-dic-2026. */
const a = (hora: number) => new Date(Date.UTC(2026, 11, 30, hora + 6));

/**
 * Spec 021, T-3, de punta a punta con la base real y un Graph falso. Demo Norte con D = 1, N = 0, gracia 1, aviso 1 a 3 días y aviso 2 a
 * 2 días; hoy 30-dic-2026:
 * - Ana (TAG pagado hasta dic, celular real y consentimiento): aviso 1 (vence el 1-ene).
 * - María (TAG pagado hasta nov, MOROSO; consentimiento): aviso 2 (último día 1-ene).
 * - Jardines (pagado hasta nov) sin consentimiento: "no aceptan". José (pagado hasta dic) con el teléfono provisional: "sin celular".
 */
describe('tarea de recordatorios (spec 021, T-3)', () => {
  let base: Awaited<ReturnType<typeof baseAislada>>;
  let app: INestApplication;
  let admin: Client;
  let job: RecordatoriosJob;
  const ids = () => idsF1();
  /** Lo que contesta el Graph falso, en orden; sin respuesta preparada, 200. */
  const respuestas: ResultadoAviso[] = [];
  /** Respuesta de un solo uso para un celular (el orden de envío sigue al id del titular, que es aleatorio). */
  const paraCelular = new Map<string, ResultadoAviso>();
  /** Gancho que corre después de cada llamada al Graph falso (p. ej. alguien paga en caja a mitad de la corrida). */
  let trasEnviar: ((x: Aviso) => Promise<void>) | null = null;
  const llamadas: Aviso[] = [];
  const correr = (hora: number) => job.correr({ ahora: a(hora), pausaMs: 0 });

  beforeAll(async () => {
    base = await baseAislada();
    Object.assign(process.env, { APP_ENV: 'test', DATABASE_URL: base.urlApp, DATABASE_URL_MIGRACIONES: base.urlApp, APP_ORIGEN: ORIGEN, KEYLOOP_HOY: '2026-12-30', RECORDATORIOS_MODO: 'registro' });
    delete process.env.RESIDENTES_HABILITADO;
    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ENVIADOR_AVISO)
      .useValue(async (x: Aviso): Promise<ResultadoAviso> => {
        llamadas.push(x);
        if (trasEnviar) await trasEnviar(x);
        const propia = paraCelular.get(x.celular);
        paraCelular.delete(x.celular);
        return propia ?? respuestas.shift() ?? { ok: true, wamid: `wamid.${llamadas.length}` };
      })
      .compile();
    app = mod.createNestApplication({ logger: process.env.TEST_LOG ? ['error'] : false });
    configurarApp(app);
    await app.init();
    job = app.get(RecordatoriosJob);
    admin = new Client({ connectionString: base.urlAdmin });
    await admin.connect();
    const { privadas, titulares, tags } = ids();
    await admin.query('UPDATE privadas SET recordatorios_activos = true, aviso_plazo_activo = true, dia_inicio_periodo = 1, dias_para_pagar = 0, meses_gracia = 1, dias_aviso = 7 WHERE id = $1', [privadas.norte]);
    await admin.query("UPDATE titulares SET celular = '8710000003' WHERE id = $1", [titulares.ana]);
    await admin.query("UPDATE tags SET pagado_hasta = '2026-12-01' WHERE id = $1", [tags['norte:10000004']]);
    for (const t of [titulares.ana, titulares.maria]) {
      await admin.query(
        "INSERT INTO avisos_whatsapp (empresa_id, privada_id, titular_id, celular, acepta, origen) SELECT empresa_id, privada_id, id, celular, true, 'caja' FROM titulares WHERE id = $1",
        [t],
      );
    }
  });
  afterAll(async () => {
    delete process.env.RECORDATORIOS_MODO;
    await admin?.end();
    await app?.close();
    await base?.destruir();
  });
  beforeEach(() => {
    llamadas.length = 0;
    respuestas.length = 0;
    paraCelular.clear();
    trasEnviar = null;
  });

  const reiniciar = async () => {
    await admin.query('DELETE FROM recordatorios_envios');
    await admin.query('DELETE FROM recordatorios_corridas');
  };
  const envios = async () =>
    (await admin.query('SELECT titular_id, tipo, periodo::text AS periodo, estado, intentos, error, wamid FROM recordatorios_envios ORDER BY tipo')).rows as {
      titular_id: string; tipo: string; periodo: string; estado: string; intentos: number; error: string | null; wamid: string | null;
    }[];

  it('antes de la hora de la privada (9:00) no abre corrida ni envía', async () => {
    expect(await correr(8)).toEqual([{ privadaId: ids().privadas.norte, resultado: 'fuera_de_hora' }]);
    expect((await admin.query('SELECT count(*)::int AS n FROM recordatorios_corridas')).rows[0].n).toBe(0);
  });

  it('con otro proceso dueño del candado no hace nada', async () => {
    const otro = new Client({ connectionString: base.urlAdmin });
    await otro.connect();
    await otro.query('SELECT pg_advisory_lock(hashtext($1))', [LLAVE_CANDADO_RECORDATORIOS]);
    try {
      expect(await correr(9)).toBe('ocupado');
    } finally {
      await otro.end();
    }
    expect(llamadas).toEqual([]);
  });

  it('9:00: aviso 1 a Ana y aviso 2 a María con la plantilla; un fallido deja la corrida abierta; el resumen lo muestra', async () => {
    paraCelular.set('8710000001', { ok: false, motivo: 'http', estado: 400, metaCodigo: 131026 }); // María
    const [r] = (await correr(9)) as Exclude<Awaited<ReturnType<typeof correr>>, string>;
    expect(r).toMatchObject({ resultado: 'pendiente', enviados: 1, fallidos: 1, inciertos: 0, sinCelular: 1, noAceptan: 1 });
    const porCelular = Object.fromEntries(llamadas.map((x) => [x.celular, x]));
    expect(porCelular['8710000003']).toMatchObject({ tipo: 'vence', parametros: ['Demo Norte', '1 ene 2027', '1 feb 2027', expect.stringMatching(/^\$[\d,]+\.\d{2}$/)] });
    expect(porCelular['8710000001']).toMatchObject({ tipo: 'plazo', parametros: ['Demo Norte', '1 dic 2026', '1 ene 2027', expect.stringMatching(/^\$[\d,]+\.\d{2}$/)] });
    const filas = await envios();
    expect(filas.map((f) => [f.tipo, f.periodo, f.intentos])).toEqual([['plazo', '2026-12-01', 1], ['vence', '2027-01-01', 1]]);
    expect(filas.filter((f) => f.estado === 'fallido')).toEqual([expect.objectContaining({ titular_id: ids().titulares.maria, tipo: 'plazo', error: '400 (meta 131026)', wamid: null })]);

    const sup = await entrar(app, 'super.norte');
    await sup.api.put(`${V}/sesion/privada`, { privadaId: ids().privadas.norte });
    const resumen = await sup.api.get(`${V}/recordatorios/resumen`);
    expect(resumen.status).toBe(200);
    expect(resumen.body).toMatchObject({ fecha: '2026-12-30', enviados: 1, fallidos: 1, inciertos: 0, sinCelular: 1, noAceptan: 1, corrida: { terminadaEn: null } });
    expect(resumen.body.pendientes).toEqual([expect.objectContaining({ estado: 'fallido', intentos: 1, seReintenta: true, error: '400 (meta 131026)' })]);
    expect(resumen.body.pendientes[0].celular).not.toMatch(/871000000/);
    const caja = await entrar(app, 'caja.norte');
    expect((await caja.api.get(`${V}/recordatorios/resumen`)).status).toBe(403);

    const historial = await sup.api.get(`${V}/titulares/${ids().titulares.ana}/historial`);
    expect(historial.body.items[0]).toMatchObject({ accion: 'recordatorio_whatsapp', frase: 'Aviso de vencimiento por WhatsApp enviado' });
  });

  it('10:00: retoma la corrida y reintenta solo el fallido (intento 2); al salir, la corrida termina', async () => {
    const [r] = (await correr(10)) as Exclude<Awaited<ReturnType<typeof correr>>, string>;
    expect(r).toMatchObject({ resultado: 'terminada', enviados: 1, fallidos: 0 });
    expect(llamadas.map((x) => x.celular)).toEqual(['8710000001']);
    expect((await envios()).map((f) => [f.estado, f.intentos])).toEqual(expect.arrayContaining([['enviado', 2], ['enviado', 1]]));
    const c = (await admin.query('SELECT enviados, fallidos, terminada_en FROM recordatorios_corridas')).rows[0];
    expect([c.enviados, c.fallidos, c.terminada_en !== null]).toEqual([2, 0, true]);
  });

  it('11:00: ya corrió hoy; no vuelve a mandar nada', async () => {
    expect(await correr(11)).toEqual([{ privadaId: ids().privadas.norte, resultado: 'ya_corrio' }]);
    expect(llamadas).toEqual([]);
  });

  it('timeout: queda incierto y nunca se reintenta; un 429 detiene la corrida y la siguiente hora sigue', async () => {
    await reiniciar();
    respuestas.push({ ok: false, motivo: 'timeout', estado: null, metaCodigo: null }, { ok: false, motivo: 'http', estado: 429, metaCodigo: 130429 });
    const [r] = (await correr(9)) as Exclude<Awaited<ReturnType<typeof correr>>, string>;
    expect(r).toMatchObject({ resultado: 'pausada', inciertos: 1, fallidos: 1 });
    expect(llamadas).toHaveLength(2);
    const [r2] = (await correr(10)) as Exclude<Awaited<ReturnType<typeof correr>>, string>;
    expect(r2).toMatchObject({ resultado: 'terminada', enviados: 1 });
    expect(llamadas).toHaveLength(3);
    expect(llamadas[2].celular).toBe(llamadas[1].celular);
    expect((await envios()).map((f) => f.estado).sort()).toEqual(['enviado', 'incierto']);
    const resumen = (await entrar(app, 'admin.demo')).api;
    await resumen.put(`${V}/sesion/privada`, { privadaId: ids().privadas.norte });
    const body = (await resumen.get(`${V}/recordatorios/resumen`)).body;
    expect(body).toMatchObject({ enviados: 1, inciertos: 1, fallidos: 0 });
    expect(body.pendientes).toEqual([expect.objectContaining({ estado: 'incierto', error: 'timeout', seReintenta: false })]);
  });

  it('quien ya pagó el periodo no recibe aviso', async () => {
    await reiniciar();
    await admin.query("UPDATE tags SET pagado_hasta = '2027-01-01' WHERE id = $1", [ids().tags['norte:10000003']]);
    try {
      const [r] = (await correr(9)) as Exclude<Awaited<ReturnType<typeof correr>>, string>;
      expect(llamadas.map((x) => x.tipo)).toEqual(['plazo']);
      expect(r).toMatchObject({ enviados: 1 });
    } finally {
      await admin.query("UPDATE tags SET pagado_hasta = '2026-12-01' WHERE id = $1", [ids().tags['norte:10000003']]);
    }
  });

  it('M3: si paga en caja entre la selección y su envío, se relee antes de reservar y no se llama a Meta para ese titular', async () => {
    await reiniciar();
    const { tags, titulares } = ids();
    // Ana (aviso 1, periodo ene) y María (aviso 2, periodo dic): el orden de envío sigue al id del titular, así que paga el que no salió primero.
    const pagos: Record<string, { titular: string; tag: string; hasta: string; antes: string }> = {
      '8710000003': { titular: titulares.maria, tag: tags['norte:10000001'], hasta: '2026-12-01', antes: '2026-11-01' },
      '8710000001': { titular: titulares.ana, tag: tags['norte:10000003'], hasta: '2027-01-01', antes: '2026-12-01' },
    };
    let pagado: (typeof pagos)[string] | null = null;
    trasEnviar = async (x) => {
      if (pagado) return;
      pagado = pagos[x.celular];
      await admin.query('UPDATE tags SET pagado_hasta = $2 WHERE id = $1', [pagado.tag, pagado.hasta]);
    };
    try {
      const [r] = (await correr(9)) as Exclude<Awaited<ReturnType<typeof correr>>, string>;
      expect(llamadas).toHaveLength(1);
      expect(r).toMatchObject({ resultado: 'terminada', enviados: 1 });
      const p = pagado as unknown as (typeof pagos)[string];
      expect((await envios()).map((f) => f.titular_id)).not.toContain(p.titular);
    } finally {
      const p = pagado as unknown as (typeof pagos)[string] | null;
      if (p) await admin.query('UPDATE tags SET pagado_hasta = $2 WHERE id = $1', [p.tag, p.antes]);
    }
  });
});

/**
 * El aviso 1 en las dos modalidades y con el titular mixto (rescatado de la spec 022, cancelada; precedente: `recordatorios-casa.e2e-spec.ts`).
 * Hoy 30-dic-2026, D = 1, gracia 1: el periodo que vence es ene 2027. El total de cada aviso 1 (RECORDATORIOS_MODO registro, leído del log)
 * es el de la vista previa de la caja con lo que propone la caja: el mismo total que dará el Pagar del portal (020 F2).
 * - Demo Norte por casa: María (UNO-A-101, con 2 TAGs que cubre la casa) y la casa UNO-C-1 (sin TAGs), pagadas hasta dic.
 * - Demo Sur por TAG: "Sur Residente" con 2 TAGs pagados hasta dic.
 * - Titular mixto: el mismo celular es UNO-C-1 en Norte (cuota por casa) y SUR-A-1 en Sur (un TAG pagado hasta dic y otro hasta nov, que
 *   debe).
 */
describe('aviso 1 por casa, por TAG y con adeudo: el mismo total que la caja', () => {
  const CUOTA = 25000;
  const A_LAS_9 = new Date(Date.UTC(2026, 11, 30, 15));
  let base: Awaited<ReturnType<typeof baseAislada>>;
  let app: INestApplication;
  let admin: Client;
  let api: Awaited<ReturnType<typeof entrar>>['api'];
  let mixtaNorte = '';
  let mixtaSur = '';
  let surResidente = '';
  const tags: Record<string, string> = {};

  /** Corre el job de hoy a las 9:00 y devuelve cada aviso 1 del log: `NNNN Privada` → { plantilla, parametros }. */
  const avisosDeHoy = async () => {
    await admin.query('DELETE FROM recordatorios_envios');
    await admin.query('DELETE FROM recordatorios_corridas');
    const avisos = new Map<string, { plantilla: string; parametros: string[] }>();
    const log = jest.spyOn(Logger.prototype, 'log');
    try {
      await app.get(RecordatoriosJob).correr({ ahora: A_LAS_9, pausaMs: 0 });
      for (const [msg] of log.mock.calls) {
        const m = /^aviso-recordatorio ••• ••• (\d{4}) (vence|vence_con_adeudo) (.+)$/.exec(String(msg));
        if (!m) continue;
        const parametros = m[3].split(' | ');
        avisos.set(`${m[1]} ${parametros[0]}`, { plantilla: m[2], parametros });
      }
    } finally {
      log.mockRestore();
    }
    return avisos;
  };
  const total = (a: { parametros: string[] } | undefined) => a?.parametros[a.parametros.length - 1];
  const vistaPrevia = async (privadaId: string, borrador: object) => {
    await api.put(`${V}/sesion/privada`, { privadaId });
    const r = await api.post(`${V}/cobro/vista-previa`, borrador);
    expect(r.status).toBe(200);
    return r.body.totalCentavos as number;
  };
  const pesos = (c: number) => `$${Math.floor(c / 100).toLocaleString('en-US')}.${String(c % 100).padStart(2, '0')}`;
  let avisos: Awaited<ReturnType<typeof avisosDeHoy>>;

  beforeAll(async () => {
    base = await baseAislada();
    process.env.RECORDATORIOS_MODO = 'registro';
    app = await appHttp(base.urlApp, '2026-12-30');
    admin = new Client({ connectionString: base.urlAdmin });
    await admin.connect();
    const { privadas, titulares } = idsF1();
    api = (await entrar(app, 'admin.demo')).api;
    await api.put(`${V}/sesion/privada`, { privadaId: privadas.norte });
    const tarifa = await api.post(`${V}/tarifas`, {
      mensualResidente: 9000, mensualProveedor: 11500, mensualPersonalEspecial: 0, cicloEscolar: 20000, nuevoTag: 20000, reposicion: 15000, portaTag: 3000,
      anualidadMesesCobrados: 12, ivaBp: 1600, mensualUnidad: CUOTA,
    });
    expect(tarifa.status).toBe(201);
    expect((await api.patch(`${V}/configuracion`, { modalidadCobro: 'por_unidad' })).status).toBe(200);
    await admin.query(
      `UPDATE privadas SET recordatorios_activos = true, aviso_plazo_activo = false, dia_inicio_periodo = 1, dias_para_pagar = 0, meses_gracia = 1, dias_aviso = 7
       WHERE id = ANY($1)`,
      [[privadas.norte, privadas.sur]],
    );
    // Norte: la casa de María y sus TAGs (su espejo) pagados hasta dic; UNO-C-1 sin TAGs, de la titular mixta.
    const casaA = (await admin.query("SELECT id FROM unidades WHERE clave = 'UNO-A-101'")).rows[0].id;
    await admin.query("UPDATE unidades SET pagado_hasta = '2026-12-01' WHERE id = $1", [casaA]);
    await admin.query("UPDATE tags SET pagado_hasta = '2026-12-01' WHERE titular_id = $1", [titulares.maria]);
    const casaC = (await admin.query(
      `INSERT INTO unidades (empresa_id, privada_id, calle_id, edificio, interior, clave, pagado_hasta)
       SELECT empresa_id, privada_id, calle_id, 'C', '1', 'UNO-C-1', '2026-12-01' FROM unidades WHERE id = $1 RETURNING id`,
      [casaA],
    )).rows[0].id;
    const residente = async (unidad: string, nombre: string, celular: string) => (await admin.query(
      `INSERT INTO titulares (empresa_id, privada_id, tipo, nombre, busqueda, unidad_id, tenencia, celular)
       SELECT empresa_id, privada_id, 'residente', $2, lower($2), id, 'propietario', $3 FROM unidades WHERE id = $1 RETURNING id`,
      [unidad, nombre, celular],
    )).rows[0].id as string;
    mixtaNorte = await residente(casaC, 'Mariana Mixta', '8710000009');
    // Sur (por TAG): una calle, dos casas y sus TAGs.
    const calle = (await admin.query(
      "INSERT INTO calles (empresa_id, privada_id, nombre, nombre_norm, clave_corta) SELECT empresa_id, id, 'Calle Sur', 'calle sur', 'SUR' FROM privadas WHERE id = $1 RETURNING id",
      [privadas.sur],
    )).rows[0].id;
    const casaSur = async (interior: string) => (await admin.query(
      "INSERT INTO unidades (empresa_id, privada_id, calle_id, edificio, interior, clave) SELECT empresa_id, privada_id, id, 'A', $2::text, 'SUR-A-' || $2::text FROM calles WHERE id = $1 RETURNING id",
      [calle, interior],
    )).rows[0].id as string;
    mixtaSur = await residente(await casaSur('1'), 'Mariana Mixta', '8710000009');
    surResidente = await residente(await casaSur('2'), 'Sur Residente', '8710000010');
    const tag = async (numero: string, titular: string, pagado: string) => {
      tags[numero] = (await admin.query(
        'INSERT INTO tags (empresa_id, privada_id, numero, titular_id, unidad_id, pagado_hasta) SELECT empresa_id, privada_id, $1, id, unidad_id, $3 FROM titulares WHERE id = $2 RETURNING id',
        [numero, titular, pagado],
      )).rows[0].id;
    };
    await tag('20000001', surResidente, '2026-12-01');
    await tag('20000002', surResidente, '2026-12-01');
    await tag('20000003', mixtaSur, '2026-12-01');
    await tag('20000004', mixtaSur, '2026-11-01');
    for (const t of [titulares.maria, mixtaNorte, mixtaSur, surResidente]) {
      await admin.query(
        "INSERT INTO avisos_whatsapp (empresa_id, privada_id, titular_id, celular, acepta, origen) SELECT empresa_id, privada_id, id, celular, true, 'caja' FROM titulares WHERE id = $1",
        [t],
      );
    }
    avisos = await avisosDeHoy();
  });
  afterAll(async () => {
    delete process.env.RECORDATORIOS_MODO;
    await admin?.end();
    await app?.close();
    await base?.destruir();
  });

  it('el job mandó el aviso 1 de ene 2027 por casa y por TAG; a la mixta también en Sur, aunque ahí debe otro TAG', () => {
    expect([...avisos.keys()].sort()).toEqual(['0001 Demo Norte', '0009 Demo Norte', '0009 Demo Sur', '0010 Demo Sur']);
    // Sin adeudo, la plantilla de siempre con su «puedes pagar hasta» (1 feb: D = 1, gracia 1, N = 0).
    expect(avisos.get('0010 Demo Sur')).toEqual({ plantilla: 'vence', parametros: ['Demo Sur', '1 ene 2027', '1 feb 2027', expect.stringMatching(/^\$[\d,]+\.\d{2}$/)] });
  });

  it('por casa (Demo Norte): el total del aviso 1 es la vista previa de la cuota de la casa, una vez, aunque la casa tenga 2 TAGs', async () => {
    const { privadas, titulares } = idsF1();
    const cuota = { renglones: [], cuotaCasa: { desde: '2027-01', meses: 1 }, metodo: 'efectivo' };
    expect(total(avisos.get('0001 Demo Norte'))).toBe(pesos(await vistaPrevia(privadas.norte, { titularId: titulares.maria, ...cuota })));
    expect(total(avisos.get('0009 Demo Norte'))).toBe(pesos(await vistaPrevia(privadas.norte, { titularId: mixtaNorte, ...cuota })));
  });

  it('por TAG (Demo Sur): el total del aviso 1 es la vista previa de una mensualidad de cada TAG', async () => {
    const renglones = ['20000001', '20000002'].map((n) => ({ tagId: tags[n], esquema: 'mensual', desde: '2027-01', meses: 1 }));
    expect(total(avisos.get('0010 Demo Sur'))).toBe(pesos(await vistaPrevia(idsF1().privadas.sur, { titularId: surResidente, renglones, metodo: 'tarjeta' })));
  });

  it('titular mixto en Sur: plantilla vence_con_adeudo y el total = vista previa de lo que propone la caja (REQ-60: el que vence junto al que debe)', async () => {
    const sur = idsF1().privadas.sur;
    await api.put(`${V}/sesion/privada`, { privadaId: sur });
    const propuesta = (await api.get(`${V}/cobro/propuesta?titularId=${mixtaSur}`)).body;
    type Renglon = { tagId: string; numero: string; estadoActual: string; desdeMes: string; meses: number };
    expect(propuesta.renglones.map((r: Renglon) => [r.numero, r.estadoActual, r.desdeMes, r.meses])).toEqual([['20000003', 'AVISAR', '2027-01', 1], ['20000004', 'MOROSO', '2026-12', 1]]);
    const renglones = propuesta.renglones.map((r: Renglon) => ({ tagId: r.tagId, esquema: 'mensual', desde: r.desdeMes, meses: r.meses }));
    const todo = pesos(await vistaPrevia(sur, { titularId: mixtaSur, metodo: 'tarjeta', renglones }));
    // Discriminante: solo el moroso da otro total.
    const pendiente = pesos(await vistaPrevia(sur, { titularId: mixtaSur, metodo: 'tarjeta', renglones: [renglones[1]] }));
    expect(todo).not.toBe(pendiente);
    // Vence el 1 ene (lo de 20000003), lo pendiente (20000004) y el total. Sin «puedes pagar hasta»: el último día de 20000003 (1 feb) es
    // falso para 20000004, que ya venció.
    expect(avisos.get('0009 Demo Sur')).toEqual({ plantilla: 'vence_con_adeudo', parametros: ['Demo Sur', 'del TAG 20000003', '1 ene 2027', pendiente, todo] });
    expect(avisos.get('0009 Demo Sur')?.parametros).not.toContain('1 feb 2027');
  });

  it('bordes de la ventana del aviso 1: con 1 día de aviso (empieza el 31) no sale en Sur; con 2 (empieza el 30) sí', async () => {
    const sur = idsF1().privadas.sur;
    const dias = async (n: number) => admin.query('UPDATE privadas SET aviso_vence_dias = $2 WHERE id = $1', [sur, n]);
    try {
      await dias(1);
      expect([...(await avisosDeHoy()).keys()].filter((k) => k.endsWith('Demo Sur'))).toEqual([]);
      await dias(2);
      expect([...(await avisosDeHoy()).keys()].filter((k) => k.endsWith('Demo Sur')).sort()).toEqual(['0009 Demo Sur', '0010 Demo Sur']);
    } finally {
      await dias(3);
    }
  });
});
