import { Logger } from '@nestjs/common';
import { ErrorApi } from '../../comun/error-api';
import { enviadorWhatsapp } from './codigo';

/**
 * Behavior to Preserve (spec 021, AC-11): el refactor del cliente de Graph no cambia lo que el código del residente
 * manda a Meta ni el 502 que ve el residente. Si el snapshot cambia, el cambio es de contrato y se revisa a propósito.
 */
const WHATSAPP = { token: 'token-de-prueba', numeroId: '1234567890', plantilla: 'codigo_acceso', idioma: 'es_MX', version: 'v21.0' };

describe('código del residente: contrato con Meta y con la web (spec 021, AC-11)', () => {
  let avisos: jest.SpyInstance;
  beforeEach(() => {
    avisos = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });
  afterEach(() => avisos.mockRestore());

  it('el cuerpo, la URL y las cabeceras hacia Graph no cambian', async () => {
    const pedir = jest.fn().mockResolvedValue(new Response('{}', { status: 200 }));
    await enviadorWhatsapp(WHATSAPP, pedir)('8711234567', 'activar', '042137');
    const [url, init] = pedir.mock.calls[0] as [string, RequestInit];
    expect({ url, method: init.method, headers: init.headers, cuerpo: JSON.parse(String(init.body)) }).toMatchSnapshot();
  });

  it('el 502 ENVIO_FALLIDO y la línea de log no cambian', async () => {
    const pedir = jest.fn().mockResolvedValue(new Response(JSON.stringify({ error: { code: 131026 } }), { status: 400 }));
    const e = (await enviadorWhatsapp(WHATSAPP, pedir)('8711234567', 'recuperar', '042137').catch((x: unknown) => x)) as ErrorApi;
    expect({ estado: e.getStatus(), cuerpo: e.getResponse(), log: avisos.mock.calls }).toMatchSnapshot();
  });

  it('un celular que no se lleva a E.164 es 502 sin llamar a Meta', async () => {
    const pedir = jest.fn();
    const e = (await enviadorWhatsapp(WHATSAPP, pedir)('12', 'activar', '042137').catch((x: unknown) => x)) as ErrorApi;
    expect([e.getStatus(), (e.getResponse() as { codigo: string }).codigo, pedir.mock.calls.length]).toEqual([502, 'ENVIO_FALLIDO', 0]);
  });
});
