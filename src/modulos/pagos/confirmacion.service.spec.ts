import { Logger } from '@nestjs/common';
import type { Config } from '../../comun/config';
import { ErrorApi } from '../../comun/error-api';
import type { CargoConsultado, PasarelaPagos } from '../../comun/openpay';
import { ErrorNegocio } from '../../core/errores';
import { transicion, type EstadoPago, type EventoPago } from '../../core/pago-en-linea';
import type { ContextoSolicitud } from '../../db/contexto-solicitud';
import type { DevolucionADevolver, PagosDb } from '../../db/pagos';
import type { CobroService } from '../cobro/cobro.service';
import { openpayFalso } from '../../../test/openpay-falso';
import { BarridoPagos } from './barrido';
import { codigoDeError, conflictoDeCobro, ConfirmacionPagos } from './confirmacion.service';

const PAGO = '6f1c1a2e-0000-4000-8000-000000000001';
/**
 * Spec 020 F2, T-2b (review #93): producción con las llaves pero el Pagar apagado (`pagar = false`, términos en borrador). `pagar` solo
 * corta ofrecer y crear pagos: confirmar, aplicar, reembolsar y el barrido siguen con el modo (S1: nunca se cortan las confirmaciones).
 */
const SIN_PAGAR = {
  pagosEnLinea: { modo: 'produccion', openpay: { modo: 'produccion', merchantId: 'm', llavePrivada: 'sk_x' }, webhook: { usuario: 'openpay-webhook', clavesSha256: ['a'.repeat(64)] }, pagar: false },
} as unknown as Config;

describe('confirmación del pago en línea: conflictos del cobro (T-3)', () => {
  it('las reglas de negocio y los 404/409/422 del cobro son conflicto (se reembolsa); lo demás se propaga', () => {
    expect(conflictoDeCobro(new ErrorNegocio('MES_YA_PAGADO', 'x'))).toBe('MES_YA_PAGADO');
    for (const [estado, codigo] of [[409, 'TOTAL_CAMBIO'], [422, 'TAG_SUSPENDIDO'], [422, 'CASA_SUSPENDIDA'], [422, 'TITULAR_EN_BAJA'], [409, 'MODALIDAD_CAMBIO'], [404, 'NO_ENCONTRADO']] as const) {
      expect(conflictoDeCobro(new ErrorApi(estado, codigo, 'x'))).toBe(codigo);
    }
    // Una carrera con la misma llave, un 400 (bug), un error de la base o cualquier otro: no se reembolsa, se reintenta.
    for (const e of [new ErrorApi(409, 'SOLICITUD_EN_CURSO', 'x'), new ErrorApi(400, 'VALIDACION', 'x'), new ErrorApi(500, 'X', 'x'), new Error('conexión perdida'), 'raro']) {
      expect(conflictoDeCobro(e)).toBeNull();
    }
  });
});

describe('confirmación del pago en línea: el webhook solo usa el tipo y los ids (T-3)', () => {
  const ubicar = jest.fn();
  const comoPasarela = jest.fn();
  const pasarela = { consultarCargo: jest.fn(), buscarCargoPorOrden: jest.fn(), reembolsar: jest.fn(), crearCargo: jest.fn() };
  const config = { pagosEnLinea: { modo: 'sandbox', openpay: { modo: 'sandbox', merchantId: 'm', llavePrivada: 'sk_x' }, webhook: null, pagar: true } } as unknown as Config;
  const servicio = (c = config) => new ConfirmacionPagos({ ubicarPorCargo: ubicar, comoPasarela } as unknown as PagosDb, {} as ContextoSolicitud, {} as CobroService, pasarela as unknown as PasarelaPagos, c);
  let log: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    log = jest.spyOn(Logger.prototype, 'log').mockImplementation();
  });
  afterEach(() => log.mockRestore());

  it('verificación: registra solo el código (saneado) y nada más', async () => {
    await servicio().notificacion({ type: 'verification', verification_code: 'abc123', otro: 'maria@example.com' });
    await servicio().notificacion({ type: 'verification', verification_code: '<script>' });
    expect(log.mock.calls.map((c) => c[0])).toEqual(['Webhook de Openpay: código de verificación abc123.', 'Webhook de Openpay: código de verificación (inválido).']);
    expect(ubicar).not.toHaveBeenCalled();
  });

  it('tipos que no son de cargo, sin id o con un id raro: nada (ni la base ni Openpay)', async () => {
    for (const cuerpo of [null, 'x', {}, { type: 'payout.created', transaction: { id: 'tr1' } }, { type: 'charge.succeeded' }, { type: 'charge.succeeded', transaction: { id: '../x' } }, { type: 42, transaction: { id: 'tr1' } }]) {
      await servicio().notificacion(cuerpo);
    }
    expect([ubicar.mock.calls.length, comoPasarela.mock.calls.length, pasarela.consultarCargo.mock.calls.length]).toEqual([0, 0, 0]);
  });

  it('un cargo: lo ubica por id y por order_id (solo si es un UUID); si no es nuestro, no consulta a Openpay', async () => {
    ubicar.mockResolvedValue(null);
    await servicio().notificacion({ type: 'charge.succeeded', transaction: { id: 'tr1', order_id: PAGO.toUpperCase(), amount: 1 } });
    await servicio().notificacion({ type: 'chargeback.created', transaction: { id: 'tr2', order_id: 'no-es-uuid' } });
    expect(ubicar.mock.calls).toEqual([['tr1', PAGO], ['tr2', null]]);
    expect(pasarela.consultarCargo).not.toHaveBeenCalled();
  });

  it('con el modo apagado confirmar no hace nada (no hay llaves)', async () => {
    const apagado = { pagosEnLinea: { modo: 'apagado', openpay: null, webhook: null, pagar: false } } as unknown as Config;
    expect(await servicio(apagado).confirmar({ pagoId: PAGO, empresaId: 'e', privadaId: 'p' }, 'barrido')).toBe('apagado');
    expect(comoPasarela).not.toHaveBeenCalled();
  });
});

describe('confirmación del pago en línea: decisiones bajo el FOR UPDATE (review #92)', () => {
  const ahora = new Date('2026-12-19T12:00:00Z');
  const base = {
    id: PAGO, empresaId: 'e', privadaId: 'p', titularId: 't', unidadId: null, medio: 'tarjeta' as const, totalCentavos: 36000, cargoServicioCentavos: 0, cargoId: 'tr1', urlPago: null, spei: null, ticketId: null,
    expiraEn: ahora, creadoEn: ahora, borrador: {}, consultadoEn: null, reembolsoIntentos: 0, actualizadoEn: ahora, ahora,
  };
  const config = { pagosEnLinea: { modo: 'sandbox', openpay: { modo: 'sandbox', merchantId: 'm', llavePrivada: 'sk_x' }, webhook: null, pagar: true } } as unknown as Config;
  const armar = (pago: object) => {
    const db = { comoPasarela: (_c: unknown, fn: (m: unknown) => unknown) => fn({}), paraConfirmar: jest.fn().mockResolvedValue(pago), marcarConsultado: jest.fn(), pasar: jest.fn(), alertar: jest.fn() };
    const pasarela = { consultarCargo: jest.fn(), buscarCargoPorOrden: jest.fn(), reembolsar: jest.fn(), crearCargo: jest.fn() };
    const s = new ConfirmacionPagos(db as unknown as PagosDb, {} as ContextoSolicitud, {} as CobroService, pasarela as unknown as PasarelaPagos, config);
    return { s, db, pasarela };
  };
  const u = { pagoId: PAGO, empresaId: 'e', privadaId: 'p' };
  let error: jest.SpyInstance;
  let warn: jest.SpyInstance;
  beforeEach(() => {
    error = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });
  afterEach(() => {
    error.mockRestore();
    warn.mockRestore();
  });

  it('B2: un por_reembolsar dentro de su espera (medida con el now() de la base) es en_espera: ni GET ni /refund, aunque lo pida el barrido', async () => {
    // Recién pasado a por_reembolsar según la base, aunque la hora de Node vaya horas adelante.
    const { s, db, pasarela } = armar({ ...base, estado: 'por_reembolsar', actualizadoEn: new Date(ahora.getTime() - 60_000) });
    jest.useFakeTimers({ now: new Date(ahora.getTime() + 5 * 3_600_000) });
    try {
      expect(await s.confirmar(u, 'barrido')).toBe('en_espera');
    } finally {
      jest.useRealTimers();
    }
    expect([db.marcarConsultado.mock.calls.length, pasarela.consultarCargo.mock.calls.length, pasarela.reembolsar.mock.calls.length]).toEqual([0, 0, 0]);
    // Pasada la espera (2 min con 0 intentos) sí consulta, el cargo guardado.
    const listo = armar({ ...base, estado: 'por_reembolsar', actualizadoEn: new Date(ahora.getTime() - 120_000) });
    listo.pasarela.consultarCargo.mockResolvedValue({ ok: false, motivo: 'timeout', estado: null, codigo: null });
    expect(await listo.s.confirmar(u, 'barrido')).toBe('pasarela_fallo');
    expect(listo.pasarela.consultarCargo).toHaveBeenCalledWith('tr1');
  });

  it('N1: el freno se mide con la hora de la base; un webhook frenado no consulta', async () => {
    const { s, pasarela } = armar({ ...base, estado: 'pendiente', consultadoEn: new Date(ahora.getTime() - 1000) });
    expect(await s.confirmar(u, 'webhook')).toBe('sin_cambio');
    expect(pasarela.consultarCargo).not.toHaveBeenCalled();
  });

  it('N2: si Openpay devuelve otro cargo que el guardado, no se aplica ni se reembolsa nada', async () => {
    const { s, db, pasarela } = armar({ ...base, estado: 'por_reembolsar', actualizadoEn: new Date(ahora.getTime() - 3_600_000) });
    pasarela.consultarCargo.mockResolvedValue({ ok: true, valor: { id: 'tr2', estado: 'completed', importeCentavos: 36000, moneda: 'MXN', ordenId: PAGO, metodo: 'card', reembolsado: false, autorizacion: null, pagadoEn: null, url: null } });
    expect(await s.confirmar(u, 'barrido')).toBe('pasarela_fallo');
    expect([pasarela.reembolsar.mock.calls.length, db.pasar.mock.calls.length]).toEqual([0, 0]);
    expect(error.mock.calls[0][0]).toMatch(/ALERTA pago .*tr2.*tr1/);
    // T-4: y queda la alerta para el panel.
    expect(db.alertar).toHaveBeenCalledWith({}, expect.objectContaining({ pagoId: PAGO, tipo: 'CARGO_DISTINTO', variante: 'id', detalle: { cargoId: 'tr1', cargoDevuelto: 'tr2' } }));
  });
});

/**
 * Con el falso de la pasarela (`test/openpay-falso.ts`) y una base en memoria que aplica la máquina de estados real (`transicion`): mata
 * sin Postgres los mutantes que hasta ahora solo mataba el e2e de CI (pedido del tester sobre `2ad2545`).
 */
describe('confirmación del pago en línea con el falso de la pasarela (T-3)', () => {
  const ahora = new Date();
  const ctxPago = { pagoId: PAGO, empresaId: 'e', privadaId: 'p' };
  const config = { pagosEnLinea: { modo: 'sandbox', openpay: { modo: 'sandbox', merchantId: 'm', llavePrivada: 'sk_x' }, webhook: null, pagar: true } } as unknown as Config;
  const cargoRemoto = (cambios: Partial<CargoConsultado> = {}): CargoConsultado => ({
    id: 'tr1', estado: 'completed', importeCentavos: 36000, moneda: 'MXN', ordenId: PAGO, metodo: 'card', reembolsado: false, autorizacion: '801585', pagadoEn: ahora, url: null, spei: null, ...cambios,
  });
  const armar = (
    pago: {
      estado: EstadoPago; cargoId?: string | null; actualizadoEn?: Date; consultadoEn?: Date | null; retenido?: boolean; devueltoCentavos?: number; medio?: 'tarjeta' | 'spei'; cargoServicioCentavos?: number;
      motivo?: string | null; recibidoCentavos?: number | null;
    },
    c: Config = config,
  ) => {
    const f = openpayFalso();
    const fila = {
      id: PAGO, empresaId: 'e', privadaId: 'p', titularId: 't', unidadId: null, medio: 'tarjeta' as 'tarjeta' | 'spei', totalCentavos: 36000, cargoServicioCentavos: 0, cargoId: 'tr1' as string | null,
      urlPago: null, spei: null, ticketId: null,
      expiraEn: new Date(ahora.getTime() + 600_000), creadoEn: ahora, borrador: { meses: 1 }, consultadoEn: null, reembolsoIntentos: 0, actualizadoEn: ahora, ahora, devueltoCentavos: 0,
      motivo: null as string | null, recibidoCentavos: null as number | null, ...pago,
    };
    const eventos: [EventoPago, object][] = [];
    const orden: string[] = [];
    const db = {
      comoPasarela: (_c: unknown, fn: (m: unknown) => unknown) => fn({}),
      ubicarPorCargo: jest.fn().mockResolvedValue(ctxPago),
      paraConfirmar: jest.fn(async () => ({ ...fila, ahora: new Date() })),
      marcarConsultado: jest.fn(),
      bitacoraSistema: jest.fn(),
      alertar: jest.fn(async (_m: unknown, _a: object) => true),
      pasar: jest.fn(async (_m: unknown, _id: string, evento: EventoPago, cambios: { cargoId?: string; motivo?: string | null; recibidoCentavos?: number | null } = {}) => {
        eventos.push([evento, cambios]);
        fila.estado = transicion(fila.estado, evento);
        if (cambios.cargoId) fila.cargoId = cambios.cargoId;
        if ('motivo' in cambios) fila.motivo = cambios.motivo ?? null;
        if (cambios.recibidoCentavos != null) fila.recibidoCentavos = cambios.recibidoCentavos;
        fila.actualizadoEn = new Date();
        return fila;
      }),
    };
    const cobro = { crear: jest.fn().mockResolvedValue({ id: 'ticket-1', folio: 7 }) };
    const contexto = { ejecutarAutorSistema: jest.fn((_m: unknown, _c: unknown, fn: () => unknown) => fn()) };
    f.durante = async (op, id) => void orden.push(`${op}:${id}`);
    const s = new ConfirmacionPagos(db as unknown as PagosDb, contexto as unknown as ContextoSolicitud, cobro as unknown as CobroService, f.pasarela, c);
    return { s, f, db, fila, eventos, orden, cobro, contexto };
  };
  let silencio: jest.SpyInstance[];
  beforeEach(() => (silencio = (['log', 'warn', 'error'] as const).map((n) => jest.spyOn(Logger.prototype, n).mockImplementation())));
  afterEach(() => silencio.forEach((x) => x.mockRestore()));

  describe('B1 (review #100, spec 025): el barrido adopta un SPEI que se quedó en creando', () => {
    const REF = { clabe: '646180109400000001', banco: 'STP', referencia: 'REF1', convenio: '1411217' };
    const adoptar = async (spei: typeof REF | null) => {
      const t = armar({ estado: 'creando', cargoId: null, medio: 'spei', cargoServicioCentavos: 600 });
      t.f.remotos.set('tr9', cargoRemoto({ id: 'tr9', estado: 'in_progress', importeCentavos: 36600, metodo: 'bank_account', autorizacion: null, pagadoEn: null, spei }));
      expect(await t.s.confirmar(ctxPago, 'barrido')).toBe('pendiente');
      return t;
    };
    it('guarda la referencia junto con el cargo (sin ella el residente no tiene a dónde transferir)', async () => {
      const t = await adoptar(REF);
      expect(t.eventos).toEqual([['cargo_creado', { cargoId: 'tr9', urlPago: null, spei: REF }]]);
    });
    it('sin CLABE válida queda pendiente con el motivo REFERENCIA_INVALIDA', async () => {
      const t = await adoptar(null);
      expect(t.eventos).toEqual([['cargo_creado', { cargoId: 'tr9', urlPago: null, spei: null, motivo: 'REFERENCIA_INVALIDA' }]]);
    });
    it('con tarjeta no cambia: solo la URL validada (S4)', async () => {
      const t = armar({ estado: 'creando', cargoId: null });
      t.f.remotos.set('tr9', cargoRemoto({ id: 'tr9', estado: 'charge_pending', autorizacion: null, pagadoEn: null, url: 'https://evil.example/x', spei: REF }));
      await t.s.confirmar(ctxPago, 'barrido');
      expect(t.eventos).toEqual([['cargo_creado', { cargoId: 'tr9', urlPago: null }]]);
    });
  });

  it('M1 (confiar en el cuerpo del webhook): un charge.succeeded con el cargo aún charge_pending en Openpay no aplica nada', async () => {
    const t = armar({ estado: 'pendiente' });
    t.f.remotos.set('tr1', cargoRemoto({ estado: 'charge_pending', autorizacion: null, pagadoEn: null }));
    await t.s.notificacion({ type: 'charge.succeeded', transaction: { id: 'tr1', order_id: PAGO, status: 'completed', amount: 360 } });
    expect(t.orden).toEqual(['consultar:tr1']);
    expect([t.cobro.crear.mock.calls.length, t.eventos.length, t.fila.estado]).toEqual([0, 0, 'pendiente']);
    // Y al revés: un cuerpo que dice «failed» no rechaza un cargo que Openpay da por completed: se aplica con lo congelado.
    const u = armar({ estado: 'pendiente' });
    u.f.remotos.set('tr1', cargoRemoto());
    await u.s.notificacion({ type: 'charge.failed', transaction: { id: 'tr1', order_id: PAGO, status: 'failed', amount: 1 } });
    expect(u.fila.estado).toBe('aplicado');
    expect(u.cobro.crear).toHaveBeenCalledWith(expect.objectContaining({ totalEsperadoCentavos: 36000, referencia: 'tr1' }), `en_linea:${PAGO}`);
    expect(u.contexto.ejecutarAutorSistema).toHaveBeenCalledWith({}, { empresaId: 'e', privadaId: 'p', autor: 'pasarela' }, expect.any(Function));
  });

  it('spec 025: un SPEI se aplica con bank_account y el importe = total + cargo; el ticket lleva el cargo aparte del total', async () => {
    const t = armar({ estado: 'pendiente', medio: 'spei', cargoServicioCentavos: 600 });
    t.f.remotos.set('tr1', cargoRemoto({ metodo: 'bank_account', importeCentavos: 36600 }));
    expect(await t.s.confirmar(ctxPago, 'webhook')).toBe('aplicado');
    expect(t.cobro.crear).toHaveBeenCalledWith(expect.objectContaining({ totalEsperadoCentavos: 36000, cargoServicioCentavos: 600, referencia: 'tr1' }), `en_linea:${PAGO}`);
    expect(t.db.bitacoraSistema.mock.calls.map((c) => c[1])).toEqual([expect.objectContaining({ accion: 'aplicar', despues: { ticketId: 'ticket-1', folio: 7, totalCentavos: 36000, cargoServicioCentavos: 600, cargoId: 'tr1' } })]);
  });

  it('spec 025 (discriminante): un SPEI por el total sin el cargo, o un cargo con tarjeta, no se aplica: MONTO_DISTINTO y CARGO_DISTINTO con alerta', async () => {
    const t = armar({ estado: 'pendiente', medio: 'spei', cargoServicioCentavos: 600 });
    t.f.remotos.set('tr1', cargoRemoto({ metodo: 'bank_account', importeCentavos: 36000 }));
    await t.s.confirmar(ctxPago, 'webhook');
    expect([t.cobro.crear.mock.calls.length, t.eventos[0]]).toEqual([0, ['no_aplica', { motivo: 'MONTO_DISTINTO', recibidoCentavos: 36000, pagadoEn: expect.any(Date) }]]);
    expect(t.db.alertar.mock.calls[0][1]).toMatchObject({ tipo: 'MONTO_DISTINTO', detalle: { medio: 'spei', totalCentavos: 36000, importeCentavos: 36600, cobradoCentavos: 36000 } });
    const u = armar({ estado: 'pendiente', medio: 'spei', cargoServicioCentavos: 600 });
    u.f.remotos.set('tr1', cargoRemoto({ metodo: 'card', importeCentavos: 36600 }));
    await u.s.confirmar(ctxPago, 'webhook');
    expect([u.cobro.crear.mock.calls.length, u.eventos[0]]).toEqual([0, ['no_aplica', { motivo: 'CARGO_DISTINTO', recibidoCentavos: 36600, pagadoEn: expect.any(Date) }]]);
  });

  it('spec 025 (frame 14): un SPEI que no se aplica guarda cuándo llegó (pagado_en, el `recibidoEn` del residente); con tarjeta no se guarda nada', async () => {
    const llego = new Date('2026-12-05T10:20:30Z');
    const t = armar({ estado: 'pendiente', medio: 'spei', cargoServicioCentavos: 600 });
    t.f.remotos.set('tr1', cargoRemoto({ metodo: 'bank_account', importeCentavos: 50_000, pagadoEn: llego }));
    await t.s.confirmar(ctxPago, 'webhook');
    expect(t.eventos[0]).toEqual(['no_aplica', { motivo: 'MONTO_DISTINTO', recibidoCentavos: 50_000, pagadoEn: llego }]);
    const sinFecha = armar({ estado: 'pendiente', medio: 'spei', cargoServicioCentavos: 600 });
    sinFecha.f.remotos.set('tr1', cargoRemoto({ metodo: 'bank_account', importeCentavos: 50_000, pagadoEn: null }));
    await sinFecha.s.confirmar(ctxPago, 'webhook');
    expect(sinFecha.eventos[0]).toEqual(['no_aplica', { motivo: 'MONTO_DISTINTO', recibidoCentavos: 50_000 }]);
    const tarjeta = armar({ estado: 'pendiente' });
    tarjeta.f.remotos.set('tr1', cargoRemoto({ importeCentavos: 50_000, pagadoEn: llego }));
    await tarjeta.s.confirmar(ctxPago, 'webhook');
    expect(tarjeta.eventos[0]).toEqual(['no_aplica', { motivo: 'MONTO_DISTINTO' }]);
  });

  it('spec 025, T-3 (discriminante): un SPEI con monto distinto queda por_reembolsar SIN /refund, con DEVOLUCION_MANUAL por lo que llegó', async () => {
    const t = armar({ estado: 'pendiente', medio: 'spei', cargoServicioCentavos: 600 });
    t.f.remotos.set('tr1', cargoRemoto({ metodo: 'bank_account', importeCentavos: 50_000 }));
    expect(await t.s.confirmar(ctxPago, 'webhook')).toBe('por_reembolsar');
    expect([t.f.reembolsos, t.orden]).toEqual([[], ['consultar:tr1']]);
    expect(t.db.alertar.mock.calls.map((c) => [(c[1] as { tipo: string }).tipo, (c[1] as { variante?: string }).variante])).toEqual([['MONTO_DISTINTO', undefined], ['DEVOLUCION_MANUAL', undefined]]);
    expect(t.db.alertar.mock.calls[1][1]).toEqual({
      empresaId: 'e', privadaId: 'p', pagoId: PAGO, tipo: 'DEVOLUCION_MANUAL',
      detalle: { cargoId: 'tr1', motivo: 'MONTO_DISTINTO', totalCentavos: 36000, importeCentavos: 36600, recibidoCentavos: 50_000, aDevolverCentavos: 50_000 },
    });
    // La tarjeta con monto distinto sigue igual: /refund por Openpay, sin devolución manual.
    const u = armar({ estado: 'pendiente' });
    u.f.remotos.set('tr1', cargoRemoto({ importeCentavos: 1 }));
    expect(await u.s.confirmar(ctxPago, 'webhook')).toBe('reembolsado');
    expect([u.f.reembolsos.length, u.db.alertar.mock.calls.map((c) => (c[1] as { tipo: string }).tipo), u.eventos[0][1]]).toEqual([1, ['MONTO_DISTINTO'], { motivo: 'MONTO_DISTINTO' }]);
  });

  it('M2 (aplicar en conflicto): si el cobro ya no aplica (MES_YA_PAGADO) no hay ticket: por_reembolsar con su motivo y /refund del cargo', async () => {
    const t = armar({ estado: 'pendiente' });
    t.f.remotos.set('tr1', cargoRemoto());
    t.cobro.crear.mockRejectedValue(new ErrorNegocio('MES_YA_PAGADO', 'ya pagado en caja'));
    expect(await t.s.confirmar(ctxPago, 'webhook')).toBe('reembolsado');
    expect(t.eventos.map(([e]) => e)).toEqual(['no_aplica', 'reembolsado']);
    expect(t.eventos[0][1]).toEqual({ motivo: 'PAGO_YA_NO_APLICA:MES_YA_PAGADO' });
    expect(t.f.reembolsos).toEqual([{ cargoId: 'tr1', descripcion: 'Reembolso de pago Keyloop' }]);
    // Monto distinto: ni siquiera intenta el cobro.
    const u = armar({ estado: 'pendiente' });
    u.f.remotos.set('tr1', cargoRemoto({ importeCentavos: 1 }));
    expect(await u.s.confirmar(ctxPago, 'webhook')).toBe('reembolsado');
    expect([u.cobro.crear.mock.calls.length, u.eventos[0]]).toEqual([0, ['no_aplica', { motivo: 'MONTO_DISTINTO' }]]);
  });

  it('spec 025, T-2 (discriminante): un SPEI que ya no aplica (p. ej. a una referencia cancelada) queda por_reembolsar SIN /refund, con alerta de devolución manual', async () => {
    // Cancelado por el residente: `expirado`. Llega la transferencia y la caja ya cobró el mes.
    const t = armar({ estado: 'expirado', medio: 'spei', cargoServicioCentavos: 600 });
    t.f.remotos.set('tr1', cargoRemoto({ metodo: 'bank_account', importeCentavos: 36600 }));
    t.cobro.crear.mockRejectedValue(new ErrorNegocio('MES_YA_PAGADO', 'ya pagado en caja'));
    expect(await t.s.confirmar(ctxPago, 'webhook')).toBe('por_reembolsar');
    expect(t.eventos).toEqual([['no_aplica', { motivo: 'PAGO_YA_NO_APLICA:MES_YA_PAGADO', recibidoCentavos: 36600, pagadoEn: expect.any(Date) }]]);
    expect(t.f.reembolsos).toEqual([]);
    // T-3: la alerta es DEVOLUCION_MANUAL (ya no REEMBOLSO_FALLIDO/spei_manual) y devuelve el total más los $6 (la causa no es del residente).
    expect(t.db.alertar.mock.calls.map((c) => c[1])).toEqual([
      {
        empresaId: 'e', privadaId: 'p', pagoId: PAGO, tipo: 'DEVOLUCION_MANUAL',
        detalle: { cargoId: 'tr1', motivo: 'PAGO_YA_NO_APLICA:MES_YA_PAGADO', totalCentavos: 36000, importeCentavos: 36600, recibidoCentavos: 36600, aDevolverCentavos: 36600 },
      },
    ]);
    // Si todavía procede, se aplica aunque esté cancelado.
    const u = armar({ estado: 'expirado', medio: 'spei', cargoServicioCentavos: 600 });
    u.f.remotos.set('tr1', cargoRemoto({ metodo: 'bank_account', importeCentavos: 36600 }));
    expect(await u.s.confirmar(ctxPago, 'webhook')).toBe('aplicado');
    // Y el barrido nunca reintenta un /refund de un SPEI por reembolsar (ni lo consulta).
    const v = armar({ estado: 'por_reembolsar', medio: 'spei', cargoServicioCentavos: 600, actualizadoEn: new Date(0), motivo: 'TICKET_ANULADO', recibidoCentavos: 36600 });
    expect(await v.s.confirmar(ctxPago, 'barrido')).toBe('en_espera');
    expect([v.orden, v.f.reembolsos]).toEqual([[], []]);
    // T-3: el barrido le pone su DEVOLUCION_MANUAL si le falta (una api anterior la dejó sin ella); `alertar` deduplica.
    expect(v.db.alertar.mock.calls.map((c) => c[1])).toEqual([
      {
        empresaId: 'e', privadaId: 'p', pagoId: PAGO, tipo: 'DEVOLUCION_MANUAL',
        detalle: { cargoId: 'tr1', motivo: 'TICKET_ANULADO', totalCentavos: 36000, importeCentavos: 36600, recibidoCentavos: 36600, aDevolverCentavos: 36600 },
      },
    ]);
  });

  it('T-2b: con el Pagar apagado (`pagar = false`, producción con términos en borrador) se consulta y se aplica igual, y un conflicto se reembolsa', async () => {
    const t = armar({ estado: 'pendiente' }, SIN_PAGAR);
    t.f.remotos.set('tr1', cargoRemoto());
    expect(await t.s.confirmar(ctxPago, 'webhook')).toBe('aplicado');
    expect([t.orden, t.fila.estado, t.cobro.crear.mock.calls.length]).toEqual([['consultar:tr1'], 'aplicado', 1]);
    // El webhook también: lo ubica, consulta y aplica.
    const w = armar({ estado: 'pendiente' }, SIN_PAGAR);
    w.f.remotos.set('tr1', cargoRemoto());
    await w.s.notificacion({ type: 'charge.succeeded', transaction: { id: 'tr1', order_id: PAGO } });
    expect([w.orden, w.fila.estado]).toEqual([['consultar:tr1'], 'aplicado']);
    // Conflicto con la caja: por_reembolsar y el /refund sale.
    const u = armar({ estado: 'pendiente' }, SIN_PAGAR);
    u.f.remotos.set('tr1', cargoRemoto());
    u.cobro.crear.mockRejectedValue(new ErrorNegocio('MES_YA_PAGADO', 'ya pagado en caja'));
    expect(await u.s.confirmar(ctxPago, 'webhook')).toBe('reembolsado');
    expect([u.orden, u.eventos.map(([e]) => e)]).toEqual([['consultar:tr1', 'reembolsar:tr1'], ['no_aplica', 'reembolsado']]);
  });

  it('M3 (el barrido repite el POST sin GET): un por_reembolsar vencido primero consulta; si Openpay ya lo reembolsó, no hay otro /refund', async () => {
    const viejo = new Date(Date.now() - 3_600_000);
    const t = armar({ estado: 'por_reembolsar', actualizadoEn: viejo });
    t.f.remotos.set('tr1', cargoRemoto({ reembolsado: true }));
    expect(await t.s.confirmar(ctxPago, 'barrido')).toBe('reembolsado');
    expect([t.orden, t.f.reembolsos.length]).toEqual([['consultar:tr1'], 0]);
    // Sin reembolsar todavía: GET y después un solo POST, del cargo guardado.
    const u = armar({ estado: 'por_reembolsar', actualizadoEn: viejo });
    u.f.remotos.set('tr1', cargoRemoto());
    expect(await u.s.confirmar(ctxPago, 'barrido')).toBe('reembolsado');
    expect(u.orden).toEqual(['consultar:tr1', 'reembolsar:tr1']);
  });

  describe('T-4: alertas (S19, S25, Q5, N3)', () => {
    const aplicado = { estado: 'aplicado' as EstadoPago, ticketId: 'ticket-1' };
    const viejo = () => new Date(Date.now() - 3_600_000);

    it('B1 (review #95, discriminante): un por_reembolsar con el cargo en chargeback_* nunca manda /refund: alerta CONTRACARGO y sigue por_reembolsar', async () => {
      for (const estado of ['chargeback_accepted', 'chargeback_pending', 'chargeback_raro_' + 'x'.repeat(80)]) {
        const t = armar({ estado: 'por_reembolsar', actualizadoEn: viejo() });
        t.f.remotos.set('tr1', cargoRemoto({ estado }));
        expect([estado, await t.s.confirmar(ctxPago, 'barrido')]).toEqual([estado, 'alerta']);
        expect([estado, t.orden, t.f.reembolsos.length, t.eventos.length, t.fila.estado]).toEqual([estado, ['consultar:tr1'], 0, 0, 'por_reembolsar']);
        expect(t.db.alertar.mock.calls.map((c) => c[1])).toEqual([{
          empresaId: 'e', privadaId: 'p', pagoId: PAGO, tipo: 'CONTRACARGO', variante: estado.length > 30 ? 'chargeback_otro' : estado,
          detalle: { cargoId: 'tr1', estadoCargo: estado, ticketId: null, totalCentavos: 36000 },
        }]);
      }
    });

    it('B1: retenido por una alerta (contracargo o parcial), el barrido lo consulta a lo más una vez al día; sin alerta, con su espera normal', async () => {
      const hace = (h: number) => new Date(Date.now() - h * 3_600_000);
      const t = armar({ estado: 'por_reembolsar', actualizadoEn: viejo(), retenido: true, consultadoEn: hace(23) });
      t.f.remotos.set('tr1', cargoRemoto({ estado: 'chargeback_accepted' }));
      expect(await t.s.confirmar(ctxPago, 'barrido')).toBe('en_espera');
      expect([t.orden, t.db.marcarConsultado.mock.calls.length, t.f.reembolsos.length]).toEqual([[], 0, 0]);
      const u = armar({ estado: 'por_reembolsar', actualizadoEn: viejo(), retenido: true, consultadoEn: hace(25) });
      u.f.remotos.set('tr1', cargoRemoto({ estado: 'chargeback_accepted' }));
      expect(await u.s.confirmar(ctxPago, 'barrido')).toBe('alerta');
      expect([u.orden, u.f.reembolsos.length]).toEqual([['consultar:tr1'], 0]);
      // Sin alerta, consultado hace 1 h y pasada su espera: sí reintenta el /refund.
      const v = armar({ estado: 'por_reembolsar', actualizadoEn: viejo(), consultadoEn: hace(1) });
      v.f.remotos.set('tr1', cargoRemoto());
      expect(await v.s.confirmar(ctxPago, 'barrido')).toBe('reembolsado');
    });

    it('R5 (discriminante): un reembolso parcial desde el dashboard no cierra el por_reembolsar ni manda otro /refund: alerta REEMBOLSADO_FUERA/parcial', async () => {
      const t = armar({ estado: 'por_reembolsar', actualizadoEn: viejo() });
      t.f.remotos.set('tr1', cargoRemoto({ reembolsado: true, reembolsadoCentavos: 10000 }));
      expect(await t.s.confirmar(ctxPago, 'barrido')).toBe('alerta');
      expect([t.orden, t.f.reembolsos.length, t.eventos.length, t.fila.estado]).toEqual([['consultar:tr1'], 0, 0, 'por_reembolsar']);
      expect(t.db.alertar.mock.calls.map((c) => c[1])).toEqual([{
        empresaId: 'e', privadaId: 'p', pagoId: PAGO, tipo: 'REEMBOLSADO_FUERA', variante: 'parcial',
        detalle: { cargoId: 'tr1', estadoCargo: 'completed', ticketId: null, totalCentavos: 36000, reembolsadoCentavos: 10000 },
      }]);
      // Por el total (o sin monto: `refunded`), se cierra como antes (AC-14), sin POST.
      for (const cambios of [{ reembolsado: true, reembolsadoCentavos: 36000 }, { estado: 'refunded', reembolsado: true }]) {
        const u = armar({ estado: 'por_reembolsar', actualizadoEn: viejo() });
        u.f.remotos.set('tr1', cargoRemoto(cambios));
        expect(await u.s.confirmar(ctxPago, 'barrido')).toBe('reembolsado');
        expect([u.f.reembolsos.length, u.db.alertar.mock.calls.length]).toEqual([0, 0]);
      }
    });

    it('R2: la variante de CONTRACARGO de un webhook desconocido es un valor fijo (sin 5xx por el CHECK de la variante)', async () => {
      const t = armar(aplicado);
      t.f.remotos.set('tr1', cargoRemoto());
      const raro = 'chargeback.' + 'z'.repeat(200);
      expect(await t.s.confirmar(ctxPago, 'webhook', raro)).toBe('alerta');
      expect(t.db.alertar.mock.calls[0][1]).toMatchObject({ tipo: 'CONTRACARGO', variante: 'chargeback.otro', detalle: { evento: raro.slice(0, 60) } });
    });

    it('S25: un aplicado que Openpay da por reembolsado (webhook) lleva alerta REEMBOLSADO_FUERA y no se toca: ni el pago, ni el ticket, ni /refund', async () => {
      const t = armar(aplicado);
      t.f.remotos.set('tr1', cargoRemoto({ estado: 'refunded', reembolsado: true }));
      await t.s.notificacion({ type: 'charge.refunded', transaction: { id: 'tr1', order_id: PAGO } });
      expect(t.orden).toEqual(['consultar:tr1']);
      expect([t.eventos.length, t.cobro.crear.mock.calls.length, t.f.reembolsos.length, t.fila.estado]).toEqual([0, 0, 0, 'aplicado']);
      expect(t.db.alertar).toHaveBeenCalledTimes(1);
      expect(t.db.alertar).toHaveBeenCalledWith({}, {
        empresaId: 'e', privadaId: 'p', pagoId: PAGO, tipo: 'REEMBOLSADO_FUERA', variante: '',
        detalle: { cargoId: 'tr1', estadoCargo: 'refunded', ticketId: 'ticket-1', totalCentavos: 36000, evento: 'charge.refunded' },
      });
      // Solo con refund.status completado (el estado sigue completed): también.
      const u = armar(aplicado);
      u.f.remotos.set('tr1', cargoRemoto({ reembolsado: true }));
      expect(await u.s.confirmar(ctxPago, 'webhook', 'charge.refunded')).toBe('alerta');
      expect(u.db.alertar.mock.calls[0][1]).toMatchObject({ tipo: 'REEMBOLSADO_FUERA' });
    });

    it('T-0 019 (R5/R6): un charge.refunded por lo que keyloop ya devolvió (devueltoCentavos) no alerta; por más, sí (mutante: no contar lo propio)', async () => {
      const t = armar({ ...aplicado, devueltoCentavos: 9000 });
      t.f.remotos.set('tr1', cargoRemoto({ reembolsado: true, reembolsadoCentavos: 9000 }));
      expect(await t.s.confirmar(ctxPago, 'webhook', 'charge.refunded')).toBe('sin_cambio');
      expect(t.db.alertar).not.toHaveBeenCalled();
      const u = armar({ ...aplicado, devueltoCentavos: 9000 });
      u.f.remotos.set('tr1', cargoRemoto({ reembolsado: true, reembolsadoCentavos: 12000 }));
      expect(await u.s.confirmar(ctxPago, 'webhook', 'charge.refunded')).toBe('alerta');
      expect(u.db.alertar.mock.calls[0][1]).toMatchObject({ tipo: 'REEMBOLSADO_FUERA', variante: '', detalle: { devueltoCentavos: 9000, reembolsadoCentavos: 12000 } });
    });

    it('S25: el regreso, el barrido y un reenvío de charge.succeeded no consultan un aplicado (T-3, AC-9); un aplicado sin novedad no lleva alerta', async () => {
      for (const evento of ['charge.succeeded', null, 'charge.created']) {
        const t = armar(aplicado);
        t.f.remotos.set('tr1', cargoRemoto({ estado: 'refunded', reembolsado: true }));
        expect([evento, await t.s.confirmar(ctxPago, 'webhook', evento)]).toEqual([evento, 'sin_cambio']);
        expect([evento, t.orden, t.db.marcarConsultado.mock.calls.length, t.db.alertar.mock.calls.length]).toEqual([evento, [], 0, 0]);
      }
      for (const origen of ['regreso', 'barrido'] as const) {
        const t = armar(aplicado);
        t.f.remotos.set('tr1', cargoRemoto({ estado: 'refunded', reembolsado: true }));
        expect([origen, await t.s.confirmar(ctxPago, origen)]).toEqual([origen, 'sin_cambio']);
        expect([origen, t.orden, t.db.marcarConsultado.mock.calls.length, t.db.alertar.mock.calls.length]).toEqual([origen, [], 0, 0]);
      }
      const t = armar(aplicado);
      t.f.remotos.set('tr1', cargoRemoto());
      expect(await t.s.confirmar(ctxPago, 'webhook', 'charge.refunded')).toBe('sin_cambio');
      expect([t.orden, t.db.alertar.mock.calls.length, t.eventos.length]).toEqual([['consultar:tr1'], 0, 0]);
    });

    it('Q5: contracargo sobre un aplicado: alerta CONTRACARGO con el estado del cargo, o con el tipo del webhook si el GET aún no lo refleja', async () => {
      const t = armar(aplicado);
      t.f.remotos.set('tr1', cargoRemoto({ estado: 'chargeback_pending' }));
      expect(await t.s.confirmar(ctxPago, 'webhook', 'chargeback.created')).toBe('alerta');
      expect(t.db.alertar.mock.calls[0][1]).toMatchObject({ tipo: 'CONTRACARGO', variante: 'chargeback_pending' });
      const u = armar(aplicado);
      u.f.remotos.set('tr1', cargoRemoto());
      expect(await u.s.confirmar(ctxPago, 'webhook', 'chargeback.created')).toBe('alerta');
      expect(u.db.alertar.mock.calls[0][1]).toMatchObject({ tipo: 'CONTRACARGO', variante: 'chargeback.created' });
      expect([t.eventos.length, u.eventos.length, t.fila.estado, u.fila.estado]).toEqual([0, 0, 'aplicado', 'aplicado']);
    });

    it('S19 / S22: monto distinto lleva alerta MONTO_DISTINTO; un conflicto con la caja (se reembolsa igual) no', async () => {
      const t = armar({ estado: 'pendiente' });
      t.f.remotos.set('tr1', cargoRemoto({ importeCentavos: 1 }));
      await t.s.confirmar(ctxPago, 'webhook');
      expect(t.db.alertar.mock.calls.map((c) => c[1])).toEqual([
        { empresaId: 'e', privadaId: 'p', pagoId: PAGO, tipo: 'MONTO_DISTINTO', detalle: { cargoId: 'tr1', medio: 'tarjeta', totalCentavos: 36000, importeCentavos: 36000, cobradoCentavos: 1, moneda: 'MXN', metodo: 'card' } },
      ]);
      const u = armar({ estado: 'pendiente' });
      u.f.remotos.set('tr1', cargoRemoto());
      u.cobro.crear.mockRejectedValue(new ErrorNegocio('MES_YA_PAGADO', 'ya pagado en caja'));
      await u.s.confirmar(ctxPago, 'webhook');
      expect(u.db.alertar).not.toHaveBeenCalled();
    });

    it('S19: el reembolso fallido lleva alerta REEMBOLSO_FALLIDO al tercer intento, no al segundo', async () => {
      const viejo = new Date(Date.now() - 3_600_000);
      const fallar = () => ({ ok: false as const, motivo: 'http' as const, estado: 402, codigo: 4001 });
      const t = armar({ estado: 'por_reembolsar', actualizadoEn: viejo, reembolsoIntentos: 1 } as never);
      t.f.remotos.set('tr1', cargoRemoto());
      t.f.responderReembolso = fallar;
      expect(await t.s.confirmar(ctxPago, 'barrido')).toBe('por_reembolsar');
      expect(t.db.alertar).not.toHaveBeenCalled();
      const u = armar({ estado: 'por_reembolsar', actualizadoEn: viejo, reembolsoIntentos: 2 } as never);
      u.f.remotos.set('tr1', cargoRemoto());
      u.f.responderReembolso = fallar;
      expect(await u.s.confirmar(ctxPago, 'barrido')).toBe('por_reembolsar');
      expect(u.db.alertar.mock.calls.map((c) => c[1])).toEqual([
        { empresaId: 'e', privadaId: 'p', pagoId: PAGO, tipo: 'REEMBOLSO_FALLIDO', detalle: { cargoId: 'tr1', intentos: 3, error: '402 (openpay 4001)', totalCentavos: 36000 } },
      ]);
    });

    it('N3: un error no clasificado al aplicar desde el barrido deja la alerta ATORADO (solo el código) y se propaga; desde el webhook, solo se propaga', async () => {
      const bloqueo = Object.assign(new Error('deadlock detected con datos'), { code: '40P01' });
      const t = armar({ estado: 'pendiente' });
      t.f.remotos.set('tr1', cargoRemoto());
      t.cobro.crear.mockRejectedValue(bloqueo);
      await expect(t.s.confirmar(ctxPago, 'barrido')).rejects.toBe(bloqueo);
      expect(t.db.alertar.mock.calls.map((c) => c[1])).toEqual([{ empresaId: 'e', privadaId: 'p', pagoId: PAGO, tipo: 'ATORADO', detalle: { error: '40P01', estadoCargo: 'completed' } }]);
      const u = armar({ estado: 'pendiente' });
      u.f.remotos.set('tr1', cargoRemoto());
      u.cobro.crear.mockRejectedValue(bloqueo);
      await expect(u.s.confirmar(ctxPago, 'webhook')).rejects.toBe(bloqueo);
      expect(u.db.alertar).not.toHaveBeenCalled();
      // Si ni la alerta se puede guardar, se propaga el error original (no el de la alerta).
      const v = armar({ estado: 'pendiente' });
      v.f.remotos.set('tr1', cargoRemoto());
      v.cobro.crear.mockRejectedValue(bloqueo);
      v.db.alertar.mockRejectedValue(new Error('sin base'));
      await expect(v.s.confirmar(ctxPago, 'barrido')).rejects.toBe(bloqueo);
    });

    it('codigoDeError: el SQLSTATE o el nombre del error, nunca su mensaje', () => {
      expect(codigoDeError(Object.assign(new Error('x'), { code: '23505' }))).toBe('23505');
      expect(codigoDeError(new TypeError('Cannot read maria@example.com'))).toBe('TypeError');
      expect(codigoDeError(Object.assign(new Error('x'), { code: 'con espacios y datos' }))).toBe('Error');
      expect(codigoDeError('raro')).toBe('desconocido');
      expect(codigoDeError(null)).toBe('desconocido');
    });
  });
});

describe('barrido del pago en línea (T-3)', () => {
  it('T-2b: con el Pagar apagado (`pagar = false`) no devuelve apagado: toma el candado, lista y concilia cada pago', async () => {
    const soltar = jest.fn();
    const pendientes = [{ pagoId: PAGO, empresaId: 'e', privadaId: 'p', estado: 'pendiente', reembolsoIntentos: 0, actualizadoEn: new Date() }];
    const db = { candadoBarrido: jest.fn().mockResolvedValue({ soltar }), porConciliar: jest.fn().mockResolvedValue(pendientes), devolucionesPorHacer: jest.fn().mockResolvedValue([]), sinConciliar: jest.fn().mockResolvedValue([]), latir: jest.fn() };
    const confirmacion = { confirmar: jest.fn().mockResolvedValue('aplicado') };
    expect(await new BarridoPagos(db as unknown as PagosDb, confirmacion as unknown as ConfirmacionPagos, SIN_PAGAR).correr()).toEqual({ aplicado: 1 });
    expect(confirmacion.confirmar).toHaveBeenCalledWith(pendientes[0], 'barrido');
    expect(soltar).toHaveBeenCalledTimes(1);
  });

  it('con el modo apagado no toma el candado ni lista pagos', async () => {
    const db = { candadoBarrido: jest.fn(), porConciliar: jest.fn() };
    const confirmacion = { confirmar: jest.fn() };
    const apagado = { pagosEnLinea: { modo: 'apagado', openpay: null, webhook: null, pagar: false } } as unknown as Config;
    expect(await new BarridoPagos(db as unknown as PagosDb, confirmacion as unknown as ConfirmacionPagos, apagado).correr()).toBe('apagado');
    expect([db.candadoBarrido.mock.calls.length, db.porConciliar.mock.calls.length, confirmacion.confirmar.mock.calls.length]).toEqual([0, 0, 0]);
  });

  describe('T-4: latido y alerta de 48 h (S19, N5)', () => {
    const config = { pagosEnLinea: { modo: 'sandbox', openpay: { modo: 'sandbox', merchantId: 'm', llavePrivada: 'sk_x' }, webhook: null, pagar: true } } as unknown as Config;
    const armarBarrido = (o: { candado?: boolean; porConciliar?: () => Promise<unknown[]>; sinConciliar?: unknown[]; alerta?: boolean } = {}) => {
      const soltar = jest.fn();
      const orden: string[] = [];
      const db = {
        candadoBarrido: jest.fn().mockResolvedValue(o.candado === false ? null : { soltar }),
        porConciliar: jest.fn(o.porConciliar ?? (async () => [{ pagoId: PAGO, empresaId: 'e', privadaId: 'p', estado: 'pendiente' }])),
        devolucionesPorHacer: jest.fn(async () => (orden.push('devolucionesPorHacer'), [])),
        sinConciliar: jest.fn(async () => (orden.push('sinConciliar'), o.sinConciliar ?? [])),
        comoPasarela: jest.fn((_c: unknown, fn: (m: unknown) => unknown) => fn({})),
        alertarSinConciliar: jest.fn().mockResolvedValue(o.alerta ?? true),
        latir: jest.fn(async () => void orden.push('latir')),
      };
      const confirmacion = { confirmar: jest.fn(async () => (orden.push('confirmar'), 'sin_cambio')) };
      return { b: new BarridoPagos(db as unknown as PagosDb, confirmacion as unknown as ConfirmacionPagos, config), db, soltar, orden, confirmacion };
    };
    let silencio: jest.SpyInstance[];
    beforeEach(() => (silencio = (['log', 'warn', 'error'] as const).map((n) => jest.spyOn(Logger.prototype, n).mockImplementation())));
    afterEach(() => silencio.forEach((x) => x.mockRestore()));

    it('una corrida completa late al final, con su resumen, y suelta el candado', async () => {
      const t = armarBarrido();
      expect(await t.b.correr()).toEqual({ sin_cambio: 1 });
      expect(t.orden).toEqual(['confirmar', 'devolucionesPorHacer', 'sinConciliar', 'latir']);
      expect(t.db.latir).toHaveBeenCalledWith({ sin_cambio: 1 });
      expect(t.soltar).toHaveBeenCalledTimes(1);
    });

    it('N5: ocupada (otra corrida tiene el candado) no concilia, no alerta ni late', async () => {
      const t = armarBarrido({ candado: false });
      expect(await t.b.correr()).toBe('ocupado');
      expect([t.db.porConciliar.mock.calls.length, t.db.sinConciliar.mock.calls.length, t.db.latir.mock.calls.length]).toEqual([0, 0, 0]);
    });

    it('si la corrida truena antes de terminar (la base), no late: el panel la verá atrasada', async () => {
      const t = armarBarrido({ porConciliar: async () => Promise.reject(new Error('sin base')) });
      await expect(t.b.correr()).rejects.toThrow('sin base');
      expect(t.db.latir).not.toHaveBeenCalled();
      expect(t.soltar).toHaveBeenCalledTimes(1);
    });

    it('S19: alerta SIN_CONCILIAR de cada pago quieto más de 48 h (bajo su candado), y la cuenta solo si la creó', async () => {
      const viejos = [{ pagoId: 'a', empresaId: 'e', privadaId: 'p1', estado: 'pendiente' }, { pagoId: 'b', empresaId: 'e', privadaId: 'p2', estado: 'por_reembolsar' }];
      const t = armarBarrido({ porConciliar: async () => [], sinConciliar: viejos });
      t.db.alertarSinConciliar.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
      expect(await t.b.correr()).toEqual({ sin_conciliar: 1 });
      expect(t.db.sinConciliar).toHaveBeenCalledWith(48);
      expect(t.db.comoPasarela.mock.calls.map((c) => c[0])).toEqual([{ empresaId: 'e', privadaId: 'p1' }, { empresaId: 'e', privadaId: 'p2' }]);
      expect(t.db.alertarSinConciliar.mock.calls.map((c) => c.slice(1))).toEqual([[viejos[0], 48, ['creando', 'pendiente', 'por_reembolsar']], [viejos[1], 48, ['creando', 'pendiente', 'por_reembolsar']]]);
      expect(t.db.latir).toHaveBeenCalledWith({ sin_conciliar: 1 });
    });
  });
});

describe('devoluciones a la tarjeta por suspensión en el barrido (T-0 019)', () => {
  const ahora = new Date('2026-12-20T12:00:00Z');
  const config = { pagosEnLinea: { modo: 'sandbox', openpay: { modo: 'sandbox', merchantId: 'm', llavePrivada: 'sk_x' }, webhook: null, pagar: true } } as unknown as Config;
  const u = { devolucionId: 'dev-1', pagoId: PAGO, empresaId: 'e', privadaId: 'p' };
  const FALLA = () => ({ ok: false as const, motivo: 'http' as const, estado: 402, codigo: 4001 });
  const armar = (d: Partial<DevolucionADevolver> = {}, cargo: Partial<CargoConsultado> = {}) => {
    const f = openpayFalso();
    f.remotos.set('tr1', { id: 'tr1', estado: 'completed', importeCentavos: 36000, moneda: 'MXN', ordenId: PAGO, metodo: 'card', reembolsado: false, autorizacion: null, pagadoEn: null, url: null, spei: null, ...cargo });
    const fila: DevolucionADevolver = {
      id: 'dev-1', pagoId: PAGO, ticketId: 'ticket-1', solicitudId: 'sol-1', cargoId: 'tr1', totalCentavos: 36000, montoCentavos: 9000, estado: 'pendiente', intentos: 0,
      estadoDesde: ahora, actualizadoEn: ahora, ahora, hechasCentavos: 0, otrasPendientes: false, forma: 'openpay', medio: 'tarjeta', ...d,
    };
    const orden: string[] = [];
    f.durante = async (op, id) => void orden.push(`${op}:${id}`);
    const db = {
      comoPasarela: (_c: unknown, fn: (m: unknown) => unknown) => fn({}),
      paraDevolver: jest.fn(async () => ({ ...fila })),
      marcarDevolucion: jest.fn(async (_m: unknown, _id: string, c: { estado?: 'hecha' | 'retenida'; error?: string }) => {
        if (c.estado) fila.estado = c.estado;
        if (c.error) fila.intentos++;
      }),
      alertar: jest.fn(async (_m: unknown, _a: object) => true),
      bitacoraSistema: jest.fn(),
    };
    const s = new ConfirmacionPagos(db as unknown as PagosDb, {} as ContextoSolicitud, {} as CobroService, f.pasarela, config);
    return { s, db, f, orden, fila };
  };
  let silencio: jest.SpyInstance[];
  beforeEach(() => (silencio = (['log', 'warn', 'error'] as const).map((n) => jest.spyOn(Logger.prototype, n).mockImplementation())));
  afterEach(() => silencio.forEach((x) => x.mockRestore()));

  it('spec 025, T-3 (M7, discriminante): una devolución manual (cargo SPEI) nunca va a Openpay: ni GET ni /refund, sigue pendiente', async () => {
    const t = armar({ forma: 'manual' }, { metodo: 'bank_account' });
    expect(await t.s.devolver(u)).toBe('sin_cambio');
    expect([t.orden, t.f.reembolsos, t.db.marcarDevolucion.mock.calls.length, t.fila.estado]).toEqual([[], [], 0, 'pendiente']);
  });

  it('spec 025, T-3 (B1 del review, discriminante): un cargo SPEI con forma openpay (fila vieja) tampoco va a Openpay', async () => {
    const t = armar({ forma: 'openpay', medio: 'spei' }, { metodo: 'bank_account' });
    expect(await t.s.devolver(u)).toBe('sin_cambio');
    expect([t.orden, t.f.reembolsos, t.db.marcarDevolucion.mock.calls.length, t.fila.estado]).toEqual([[], [], 0, 'pendiente']);
  });

  it('GET antes del POST; el /refund lleva el monto (parcial) y la devolución queda hecha con el id de Openpay', async () => {
    const t = armar();
    expect(await t.s.devolver(u)).toBe('hecha');
    expect(t.orden).toEqual(['consultar:tr1', 'reembolsar:tr1']);
    expect(t.f.reembolsos).toEqual([{ cargoId: 'tr1', descripcion: 'Devolucion por suspension Keyloop', importeCentavos: 9000 }]);
    expect(t.db.marcarDevolucion.mock.calls.map((c) => c[2])).toEqual([{ estado: 'hecha', reembolsoId: 'trrtr1-1' }]);
    expect(t.db.bitacoraSistema.mock.calls[0][1]).toMatchObject({ pagoId: PAGO, accion: 'devolucion_hecha', despues: { devolucionId: 'dev-1', montoCentavos: 9000, reembolsoId: 'trrtr1-1' } });
    expect(t.db.alertar).not.toHaveBeenCalled();
  });

  it('con contracargo nunca /refund: retenida con alerta CONTRACARGO (mutante: quitar el chequeo de contracargo)', async () => {
    const t = armar({}, { estado: 'chargeback_pending' });
    expect(await t.s.devolver(u)).toBe('retenida');
    expect([t.orden, t.f.reembolsos.length]).toEqual([['consultar:tr1'], 0]);
    expect(t.db.marcarDevolucion.mock.calls.map((c) => c[2])).toEqual([{ estado: 'retenida', motivo: 'CONTRACARGO' }]);
    expect(t.db.alertar.mock.calls.map((c) => c[1])).toEqual([{
      empresaId: 'e', privadaId: 'p', pagoId: PAGO, tipo: 'CONTRACARGO', variante: 'chargeback_pending',
      detalle: { devolucionId: 'dev-1', solicitudId: 'sol-1', ticketId: 'ticket-1', montoCentavos: 9000, cargoId: 'tr1', estadoCargo: 'chargeback_pending' },
    }]);
  });

  it('si el GET ya refleja la devolución, hecha sin POST; si algo no cuadra (reembolso de fuera), retenida con REEMBOLSADO_FUERA/devolucion', async () => {
    const t = armar({ hechasCentavos: 5000 }, { reembolsado: true, reembolsadoCentavos: 14000 });
    expect(await t.s.devolver(u)).toBe('hecha');
    expect([t.orden, t.db.marcarDevolucion.mock.calls[0][2]]).toEqual([['consultar:tr1'], { estado: 'hecha', reembolsoId: null }]);
    const v = armar({ hechasCentavos: 5000 }, { reembolsado: true, reembolsadoCentavos: 20000 });
    expect(await v.s.devolver(u)).toBe('retenida');
    expect([v.orden, v.db.alertar.mock.calls[0][1]]).toEqual([['consultar:tr1'], expect.objectContaining({ tipo: 'REEMBOLSADO_FUERA', variante: 'devolucion:dev-1' })]);
  });

  it('un /refund fallido suma un intento y se reintenta con espera; al 3.º, alerta REEMBOLSO_FALLIDO con la variante = id de la devolución', async () => {
    const t = armar({ intentos: 2, actualizadoEn: new Date(ahora.getTime() - 5 * 3_600_000) });
    t.f.responderReembolso = FALLA;
    expect(await t.s.devolver(u)).toBe('pendiente');
    expect(t.db.marcarDevolucion.mock.calls.map((c) => c[2])).toEqual([{ error: '402 (openpay 4001)' }]);
    expect(t.db.alertar.mock.calls.map((c) => [(c[1] as { tipo: string }).tipo, (c[1] as { variante: string }).variante])).toEqual([['REEMBOLSO_FALLIDO', 'dev-1']]);
    const dos = armar({ intentos: 0 });
    dos.f.responderReembolso = FALLA;
    expect(await dos.s.devolver(u)).toBe('pendiente');
    expect(dos.db.alertar).not.toHaveBeenCalled();
    // Dentro de la espera (1 intento: 4 min), ni GET ni POST.
    const espera = armar({ intentos: 1, actualizadoEn: new Date(ahora.getTime() - 60_000) });
    expect(await espera.s.devolver(u)).toBe('en_espera');
    expect(espera.orden).toEqual([]);
  });

  it('RC-1 (review #96): con devoluciones hechas y un /refund anterior fallido, retenida con REEMBOLSO_FALLIDO y sin otro POST (aunque el GET cuadre)', async () => {
    const t = armar({ hechasCentavos: 5000, intentos: 1, actualizadoEn: new Date(ahora.getTime() - 5 * 3_600_000) }, { reembolsado: true, reembolsadoCentavos: 5000 });
    expect(await t.s.devolver(u)).toBe('retenida');
    expect([t.orden, t.f.reembolsos.length]).toEqual([['consultar:tr1'], 0]);
    expect(t.db.marcarDevolucion.mock.calls.map((c) => c[2])).toEqual([{ estado: 'retenida', motivo: 'REEMBOLSO_FALLIDO' }]);
    expect(t.db.alertar.mock.calls.map((c) => [(c[1] as { tipo: string }).tipo, (c[1] as { variante: string }).variante])).toEqual([['REEMBOLSO_FALLIDO', 'dev-1']]);
  });

  it('pendiente más de 48 h: alerta SIN_CONCILIAR (variante devolucion:<id>) y sigue; ya no pendiente, nada; modo apagado, nada', async () => {
    const t = armar({ estadoDesde: new Date(ahora.getTime() - 49 * 3_600_000) });
    t.f.responderReembolso = FALLA;
    expect(await t.s.devolver(u)).toBe('pendiente');
    expect(t.db.alertar.mock.calls[0][1]).toMatchObject({ tipo: 'SIN_CONCILIAR', variante: 'devolucion:dev-1', detalle: { devolucionId: 'dev-1' } });
    const hecha = armar({ estado: 'hecha' });
    expect([await hecha.s.devolver(u), hecha.orden]).toEqual(['sin_cambio', []]);
    const apagado = new ConfirmacionPagos({} as PagosDb, {} as ContextoSolicitud, {} as CobroService, openpayFalso().pasarela, { pagosEnLinea: { modo: 'apagado', openpay: null } } as unknown as Config);
    expect(await apagado.devolver(u)).toBe('apagado');
  });

  it('el barrido corre las devoluciones pendientes y las cuenta como devolucion_<resultado>; el error de una no corta las demás', async () => {
    const db = {
      candadoBarrido: jest.fn().mockResolvedValue({ soltar: jest.fn() }), porConciliar: jest.fn().mockResolvedValue([]), sinConciliar: jest.fn().mockResolvedValue([]), latir: jest.fn(),
      devolucionesPorHacer: jest.fn().mockResolvedValue([u, { ...u, devolucionId: 'dev-2' }, { ...u, devolucionId: 'dev-3' }]),
    };
    const confirmacion = { devolver: jest.fn().mockResolvedValueOnce('hecha').mockRejectedValueOnce(new Error('sin base')).mockResolvedValueOnce('retenida') };
    expect(await new BarridoPagos(db as unknown as PagosDb, confirmacion as unknown as ConfirmacionPagos, config).correr()).toEqual({ devolucion_hecha: 1, devolucion_error: 1, devolucion_retenida: 1 });
  });
});
