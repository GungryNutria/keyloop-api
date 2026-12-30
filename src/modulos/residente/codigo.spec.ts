import { Logger } from '@nestjs/common';
import type { Config } from '../../comun/config';
import { ErrorApi } from '../../comun/error-api';
import { enmascarar, enviadorRegistro, enviadorWhatsapp, TIMEOUT_WHATSAPP_MS } from './codigo';
import { enviadorPara } from './residente.module';

const WHATSAPP = { token: 'token-de-prueba', numeroId: '1234567890', plantilla: 'codigo_acceso', idioma: 'es_MX', version: 'v21.0' };

describe('código por celular (modo registro)', () => {
  it('enmascara el celular: solo los últimos 4 dígitos', () => {
    expect(enmascarar('8711234567')).toBe('••• ••• 4567');
  });

  it('escribe el código en el log con el celular enmascarado, nunca completo', async () => {
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    await enviadorRegistro('8711234567', 'activar', '123456');
    expect(log).toHaveBeenCalledWith('codigo-residente ••• ••• 4567 activar 123456');
    expect(String(log.mock.calls[0][0])).not.toContain('871123');
    log.mockRestore();
  });
});

describe('enviadorWhatsapp (spec 020, T-2, AC-6)', () => {
  const respuesta = (status: number, cuerpo: unknown = {}) => new Response(JSON.stringify(cuerpo), { status, headers: { 'Content-Type': 'application/json' } });
  let avisos: jest.SpyInstance;
  beforeEach(() => {
    avisos = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });
  afterEach(() => avisos.mockRestore());

  it('manda la plantilla de autenticación por la Graph API: E.164, código en el cuerpo y en el botón, token como Bearer y timeout de 10 s', async () => {
    const pedir = jest.fn().mockResolvedValue(respuesta(200, { messages: [{ id: 'wamid.x' }] }));
    await enviadorWhatsapp(WHATSAPP, pedir)('8711234567', 'activar', '042137');
    expect(pedir).toHaveBeenCalledTimes(1);
    const [url, init] = pedir.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://graph.facebook.com/v21.0/1234567890/messages');
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({ Authorization: 'Bearer token-de-prueba', 'Content-Type': 'application/json' });
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(String(init.body))).toEqual({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: '+528711234567',
      type: 'template',
      template: {
        name: 'codigo_acceso',
        language: { code: 'es_MX' },
        components: [
          { type: 'body', parameters: [{ type: 'text', text: '042137' }] },
          { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: '042137' }] },
        ],
      },
    });
    expect(TIMEOUT_WHATSAPP_MS).toBe(10_000);
  });

  const fallaCon = async (pedir: jest.Mock) => {
    const e = await enviadorWhatsapp(WHATSAPP, pedir)('8711234567', 'recuperar', '042137').catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ErrorApi);
    expect([(e as ErrorApi).getStatus(), ((e as ErrorApi).getResponse() as { codigo: string }).codigo]).toEqual([502, 'ENVIO_FALLIDO']);
    const linea = String(avisos.mock.calls[0][0]);
    for (const secreto of ['token-de-prueba', '042137', '8711234567']) expect(linea).not.toContain(secreto);
    return linea;
  };

  it('un error de Meta (4xx/5xx) es 502 ENVIO_FALLIDO y el log solo lleva el estado y el celular enmascarado', async () => {
    expect(await fallaCon(jest.fn().mockResolvedValue(respuesta(400, { error: { code: 131026, message: 'x' } })))).toBe('whatsapp-fallo ••• ••• 4567 recuperar 400 (meta 131026)');
    avisos.mockClear();
    expect(await fallaCon(jest.fn().mockResolvedValue(new Response('no json', { status: 503 })))).toBe('whatsapp-fallo ••• ••• 4567 recuperar 503');
  });

  it('el timeout y un error de red también son 502 ENVIO_FALLIDO', async () => {
    const timeout = Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
    expect(await fallaCon(jest.fn().mockRejectedValue(timeout))).toMatch(/ timeout$/);
    avisos.mockClear();
    expect(await fallaCon(jest.fn().mockRejectedValue(new TypeError('fetch failed')))).toMatch(/ red$/);
  });
});

describe('enviadorPara (CODIGO_MODO)', () => {
  const base: Config = {
    appEnv: 'development', correo: null, puerto: 3000, databaseUrl: '', databaseUrlMigraciones: '', appOrigen: '', keyloopHoy: undefined, sesionInactividadHoras: 4, sesionVidaMaximaHoras: 14,
    confiarProxies: 0, residentesHabilitado: true, codigoModo: 'registro', whatsapp: null,
    recordatorios: { modo: 'apagado', plantillaVence: null, plantillaVenceConAdeudo: null, plantillaPlazo: null }, residenteSesion: { inactividadDias: 7, vidaMaximaDias: 30 },
    documentos: null, documentosAltaExigir: false, firmasAltaExigir: false, fraseClavesSha256: null,
    pagosEnLinea: { modo: 'apagado', openpay: null, webhook: null, pagar: false },
  };

  it('con modo registro usa el registro', () => {
    expect(enviadorPara(base)).toBe(enviadorRegistro);
  });

  it('spec 031: con modo ninguno no hay código que mandar: no cae en registro y enviar falla', async () => {
    const aviso = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const enviar = enviadorPara({ ...base, codigoModo: 'ninguno' });
    expect(aviso).toHaveBeenCalledWith(expect.stringContaining('CODIGO_MODO=ninguno'));
    aviso.mockRestore();
    expect(enviar).not.toBe(enviadorRegistro);
    await expect(enviar('8711234567', 'activar', '123456')).rejects.toThrow(/ninguno/);
  });

  it('con modo whatsapp usa la Cloud API', () => {
    const enviar = enviadorPara({ ...base, appEnv: 'production', codigoModo: 'whatsapp', whatsapp: WHATSAPP });
    expect(enviar).not.toBe(enviadorRegistro);
    expect(typeof enviar).toBe('function');
  });

  it('sin proveedor y con las rutas encendidas falla claro en lugar de caer en registro', () => {
    expect(() => enviadorPara({ ...base, appEnv: 'production', codigoModo: null })).toThrow(/CODIGO_MODO/);
  });

  it('sin proveedor y con las rutas apagadas (producción) arranca, pero enviar falla', async () => {
    const enviar = enviadorPara({ ...base, appEnv: 'production', residentesHabilitado: false, codigoModo: null });
    await expect(enviar('8711234567', 'activar', '123456')).rejects.toThrow(/proveedor/);
  });
});
