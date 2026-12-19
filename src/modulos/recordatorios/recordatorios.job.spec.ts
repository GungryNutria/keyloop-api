import { Logger } from '@nestjs/common';
import type { Config } from '../../comun/config';
import type { TareaDb } from '../../db/tarea';
import type { CobroService } from '../cobro/cobro.service';
import type { ResultadoAviso } from './enviador-aviso';
import * as envios from './envios';
import { RecordatoriosJob } from './recordatorios.job';

// Sin el cobro real (pdfkit es ESM) ni la base: el SQL de `envios.ts` se prueba en la integración.
jest.mock('../cobro/cobro.service', () => ({ CobroService: class {} }));
jest.mock('./envios');
const sql = jest.mocked(envios);

const PRIVADA = { empresaId: 'emp-1', privadaId: 'priv-1', zonaHoraria: 'America/Monterrey', recordatoriosHora: 9 };
const FILA_PRIVADA = {
  id: 'priv-1', nombre: 'Demo Norte', mesesGracia: 1, diasAviso: 7, diaInicioPeriodo: 1, diasParaPagar: 0, metodoPagoOmision: 'efectivo',
  avisoVenceDias: 3, avisoPlazoActivo: false, avisoPlazoDias: 2,
};
/** 9:00 en Monterrey (UTC−6). */
const A_LAS_9 = new Date('2026-12-30T15:00:00Z');
const titulares = ['t-1', 't-2', 't-3'].map((id, i) => ({ id, estado: 'activo', celular: `871000000${i + 1}` }));
const tags = titulares.map((t, i) => ({ id: `g-${i + 1}`, titularId: t.id, pagadoHasta: '2026-12-01', sinCobro: false, estadoAdmin: 'activo', suspendidoDesde: null, reanudadoPeriodo: null }));

function armar(resultados: ResultadoAviso[], o: { terminada?: boolean; modo?: 'apagado' | 'registro'; candado?: boolean; dosPrivadas?: boolean } = {}) {
  const soltar = jest.fn(async () => undefined);
  const m = {
    findOneByOrFail: jest.fn(async () => FILA_PRIVADA),
    find: jest.fn(async (entidad: { name: string }) => (entidad.name === 'Titular' ? titulares : tags)),
    query: jest.fn(async () => titulares.map((t) => ({ titular_id: t.id, acepta: true, celular: t.celular }))),
  };
  const db = {
    candado: jest.fn(async () => (o.candado === false ? null : { soltar })),
    privadas: jest.fn(async () => (o.dosPrivadas ? [PRIVADA, { ...PRIVADA, privadaId: 'priv-2' }] : [PRIVADA])),
    leer: jest.fn((_ctx: unknown, fn: (x: unknown) => Promise<unknown>) => fn(m)),
    escribir: jest.fn((_ctx: unknown, fn: (x: unknown) => Promise<unknown>) => fn(m)),
  };
  const cobro = {
    propuesta: jest.fn(async (titularId: string) => ({ titularId, renglones: [{ tagId: `g-${titularId.slice(-1)}`, esquema: 'mensual', desdeMes: '2027-01', meses: 1, estadoActual: 'AVISAR' }], avisos: [] })),
    vistaPrevia: jest.fn(async () => ({ totalCentavos: 60000 })),
  };
  const pendientes = [...resultados];
  const enviar = jest.fn(async () => pendientes.shift() ?? ({ ok: true, wamid: 'w' } as ResultadoAviso));
  sql.reservarCorrida.mockResolvedValue({ id: 'cor-1', terminadaEn: o.terminada ? new Date() : null });
  sql.reservarEnvio.mockImplementation(async (_m, _ctx, _c, cand) => ({ id: `env-${cand.titularId}`, intentos: 1 }));
  sql.guardarDesenlace.mockResolvedValue(undefined);
  sql.cerrarCorrida.mockResolvedValue(undefined);
  const config = { keyloopHoy: '2026-12-30', recordatorios: { modo: o.modo ?? 'registro', plantillaVence: null, plantillaPlazo: null } } as unknown as Config;
  const job = new RecordatoriosJob(db as unknown as TareaDb, cobro as unknown as CobroService, enviar, config);
  return { job, enviar, db, soltar, cobro };
}

describe('RecordatoriosJob (spec 021, T-3)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    for (const k of ['log', 'warn', 'error'] as const) jest.spyOn(Logger.prototype, k).mockImplementation();
  });
  afterEach(() => jest.restoreAllMocks());
  const correr = (job: RecordatoriosJob, ahora = A_LAS_9) => job.correr({ ahora, pausaMs: 0 });

  it('manda la plantilla con privada, vence, último día y total; todo enviado ⇒ la corrida termina; suelta el candado', async () => {
    const { job, enviar, soltar } = armar([]);
    expect(await correr(job)).toEqual([{ privadaId: 'priv-1', resultado: 'terminada', enviados: 3, fallidos: 0, inciertos: 0, sinCelular: 0, noAceptan: 0 }]);
    expect(enviar).toHaveBeenCalledWith({ celular: '8710000001', tipo: 'vence', parametros: ['Demo Norte', '1 ene 2027', '1 feb 2027', '$600.00'] });
    expect(sql.cerrarCorrida).toHaveBeenCalledWith(expect.anything(), 'cor-1', { sinCelular: 0, noAceptan: 0 }, true);
    expect(soltar).toHaveBeenCalled();
  });

  it('incierto (timeout o red): no deja la corrida abierta para reintentar', async () => {
    const { job } = armar([{ ok: false, motivo: 'timeout', estado: null, metaCodigo: null }, { ok: false, motivo: 'red', estado: null, metaCodigo: null }]);
    expect(await correr(job)).toEqual([expect.objectContaining({ resultado: 'terminada', enviados: 1, inciertos: 2 })]);
    expect(sql.guardarDesenlace.mock.calls.map((c) => c[4].estado)).toEqual(['incierto', 'incierto', 'enviado']);
  });

  it('fallido con intentos de sobra: la corrida queda abierta para que la siguiente hora lo reintente', async () => {
    const { job } = armar([{ ok: false, motivo: 'http', estado: 400, metaCodigo: 131026 }]);
    expect(await correr(job)).toEqual([expect.objectContaining({ resultado: 'pendiente', fallidos: 1, enviados: 2 })]);
    expect(sql.cerrarCorrida).toHaveBeenCalledWith(expect.anything(), 'cor-1', expect.anything(), false);
  });

  it('fallido en el tercer intento: ya no se reintenta y la corrida termina', async () => {
    const { job } = armar([{ ok: false, motivo: 'http', estado: 400, metaCodigo: null }]);
    sql.reservarEnvio.mockImplementation(async (_m, _ctx, _c, cand) => ({ id: `env-${cand.titularId}`, intentos: 3 }));
    expect(await correr(job)).toEqual([expect.objectContaining({ resultado: 'terminada', fallidos: 1 })]);
  });

  it('429 de Meta: se detiene en ese aviso (los demás no salen) y la corrida queda abierta', async () => {
    const { job, enviar } = armar([{ ok: true, wamid: 'w' }, { ok: false, motivo: 'http', estado: 429, metaCodigo: 130429 }]);
    expect(await correr(job)).toEqual([expect.objectContaining({ resultado: 'pausada', enviados: 1, fallidos: 1 })]);
    expect(enviar).toHaveBeenCalledTimes(2);
    expect(sql.cerrarCorrida).toHaveBeenCalledWith(expect.anything(), 'cor-1', expect.anything(), false);
  });

  it('un 429 detiene toda la corrida: la segunda privada no llama a Meta (va en la siguiente hora)', async () => {
    const { job, enviar } = armar([{ ok: false, motivo: 'http', estado: 429, metaCodigo: null }], { dosPrivadas: true });
    expect(await correr(job)).toEqual([expect.objectContaining({ privadaId: 'priv-1', resultado: 'pausada' })]);
    expect(enviar).toHaveBeenCalledTimes(1);
    expect(sql.reservarCorrida).toHaveBeenCalledTimes(1);
  });

  it('sin 429, las dos privadas corren', async () => {
    const { job } = armar([], { dosPrivadas: true });
    expect((await correr(job)) as unknown[]).toHaveLength(2);
  });

  it('la pausa entre envíos va solo entre llamadas reales a Meta: sin reserva no espera', async () => {
    const espera = jest.spyOn(global, 'setTimeout');
    const pausas = () => espera.mock.calls.filter((c) => c[1] === 7).length;
    const conReserva = armar([]);
    await conReserva.job.correr({ ahora: A_LAS_9, pausaMs: 7 });
    expect(pausas()).toBe(2); // 3 llamadas, 2 pausas
    espera.mockClear();
    const sinReserva = armar([]);
    sql.reservarEnvio.mockResolvedValue(null);
    await sinReserva.job.correr({ ahora: A_LAS_9, pausaMs: 7 });
    expect(pausas()).toBe(0);
    expect(sinReserva.enviar).not.toHaveBeenCalled();
  });

  it('sin reserva (ya pagó, ya se envió o quedó incierto) no llama a Meta', async () => {
    const { job, enviar } = armar([]);
    sql.reservarEnvio.mockResolvedValue(null);
    expect(await correr(job)).toEqual([expect.objectContaining({ resultado: 'terminada', enviados: 0 })]);
    expect(enviar).not.toHaveBeenCalled();
  });

  it('si el enviador lanza, el aviso queda incierto (no se sabe si salió)', async () => {
    const { job, enviar } = armar([]);
    enviar.mockRejectedValueOnce(new Error('x'));
    await correr(job);
    expect(sql.guardarDesenlace.mock.calls[0][4]).toMatchObject({ estado: 'incierto', error: 'excepcion' });
  });

  it('ya corrió hoy, antes de la hora o después de las 20: no selecciona ni envía', async () => {
    const terminada = armar([], { terminada: true });
    expect(await correr(terminada.job)).toEqual([{ privadaId: 'priv-1', resultado: 'ya_corrio' }]);
    expect(terminada.db.leer).not.toHaveBeenCalled();
    const temprano = armar([]);
    sql.reservarCorrida.mockClear();
    expect(await correr(temprano.job, new Date('2026-12-30T14:59:00Z'))).toEqual([{ privadaId: 'priv-1', resultado: 'fuera_de_hora' }]);
    expect(await correr(temprano.job, new Date('2026-12-31T03:00:00Z'))).toEqual([{ privadaId: 'priv-1', resultado: 'fuera_de_hora' }]);
    expect(sql.reservarCorrida).not.toHaveBeenCalled();
  });

  it('apagado no toca la base; sin candado (otra corrida) no hace nada', async () => {
    const apagado = armar([], { modo: 'apagado' });
    expect(await correr(apagado.job)).toBe('apagado');
    expect(apagado.db.candado).not.toHaveBeenCalled();
    const ocupado = armar([], { candado: false });
    expect(await correr(ocupado.job)).toBe('ocupado');
    expect(ocupado.db.privadas).not.toHaveBeenCalled();
  });

  it('sin nada que cobrar (total 0) no hay aviso, pero no en silencio: cada candidato queda en el log (spec 022)', async () => {
    const { job, enviar, cobro } = armar([]);
    cobro.vistaPrevia.mockResolvedValue({ totalCentavos: 0 });
    await correr(job);
    expect(enviar).not.toHaveBeenCalled();
    const avisos = jest.mocked(Logger.prototype.warn).mock.calls.map(([m]) => String(m)).filter((m) => m.startsWith('recordatorios-sin-monto'));
    expect(avisos).toEqual(['t-1', 't-2', 't-3'].map((t) => `recordatorios-sin-monto privada=priv-1 titular=${t} tipo=vence periodo=2027-01`));
  });

  it('con total no avisa «sin monto»', async () => {
    const { job } = armar([]);
    await correr(job);
    expect(jest.mocked(Logger.prototype.warn).mock.calls.some(([m]) => String(m).startsWith('recordatorios-sin-monto'))).toBe(false);
  });
});
