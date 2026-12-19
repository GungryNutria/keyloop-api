import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Client } from 'pg';
import { configurarApp } from '../src/app';
import { AppModule } from '../src/app.module';
import { LLAVE_CANDADO_RECORDATORIOS } from '../src/db/tarea';
import { ENVIADOR_AVISO, type Aviso, type ResultadoAviso } from '../src/modulos/recordatorios/enviador-aviso';
import { RecordatoriosJob } from '../src/modulos/recordatorios/recordatorios.job';
import { baseAislada, entrar, idsF1, ORIGEN } from './arnes';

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
