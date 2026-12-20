import { Logger } from '@nestjs/common';
import type { Config } from '../../comun/config';
import { ErrorApi } from '../../comun/error-api';
import type { PasarelaPagos } from '../../comun/openpay';
import { ErrorNegocio } from '../../core/errores';
import type { ContextoSolicitud } from '../../db/contexto-solicitud';
import type { PagosDb } from '../../db/pagos';
import type { CobroService } from '../cobro/cobro.service';
import { conflictoDeCobro, ConfirmacionPagos } from './confirmacion.service';

const PAGO = '6f1c1a2e-0000-4000-8000-000000000001';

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
  const config = { pagosEnLinea: { modo: 'sandbox', openpay: { modo: 'sandbox', merchantId: 'm', llavePrivada: 'sk_x' }, webhook: null } } as unknown as Config;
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
    const apagado = { pagosEnLinea: { modo: 'apagado', openpay: null, webhook: null } } as unknown as Config;
    expect(await servicio(apagado).confirmar({ pagoId: PAGO, empresaId: 'e', privadaId: 'p' }, 'barrido')).toBe('apagado');
    expect(comoPasarela).not.toHaveBeenCalled();
  });
});
