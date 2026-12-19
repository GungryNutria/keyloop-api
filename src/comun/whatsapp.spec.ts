import { Logger } from '@nestjs/common';
import { describirFallo, enmascarar, enviarPlantilla, TIMEOUT_WHATSAPP_MS } from './whatsapp';

const W = { token: 'token-de-prueba', numeroId: '1234567890', version: 'v21.0' };
const MENSAJE = { to: '+528711234567', plantilla: 'recordatorio_vence', idioma: 'es_MX', componentes: [{ type: 'body', parameters: [{ type: 'text', text: 'Las Lomas' }] }] };
const respuesta = (status: number, cuerpo: unknown = {}) => new Response(JSON.stringify(cuerpo), { status, headers: { 'Content-Type': 'application/json' } });

describe('enviarPlantilla (spec 021, T-1)', () => {
  it('hace el POST a la Graph API con Bearer, la plantilla y el timeout, y devuelve el wamid', async () => {
    const pedir = jest.fn().mockResolvedValue(respuesta(200, { messages: [{ id: 'wamid.abc' }] }));
    expect(await enviarPlantilla(W, MENSAJE, pedir)).toEqual({ ok: true, wamid: 'wamid.abc' });
    const [url, init] = pedir.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://graph.facebook.com/v21.0/1234567890/messages');
    expect(init).toMatchObject({ method: 'POST', headers: { Authorization: 'Bearer token-de-prueba', 'Content-Type': 'application/json' } });
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(String(init.body))).toEqual({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: '+528711234567',
      type: 'template',
      template: { name: 'recordatorio_vence', language: { code: 'es_MX' }, components: MENSAJE.componentes },
    });
    expect(TIMEOUT_WHATSAPP_MS).toBe(10_000);
  });

  it('un 2xx sin cuerpo legible sigue siendo envío aceptado, con wamid nulo', async () => {
    expect(await enviarPlantilla(W, MENSAJE, jest.fn().mockResolvedValue(new Response('', { status: 200 })))).toEqual({ ok: true, wamid: null });
  });

  it('un no 2xx es motivo http con el estado y el código de Meta si vino', async () => {
    expect(await enviarPlantilla(W, MENSAJE, jest.fn().mockResolvedValue(respuesta(429, { error: { code: 130429 } })))).toEqual({ ok: false, motivo: 'http', estado: 429, metaCodigo: 130429 });
    expect(await enviarPlantilla(W, MENSAJE, jest.fn().mockResolvedValue(new Response('no json', { status: 503 })))).toEqual({ ok: false, motivo: 'http', estado: 503, metaCodigo: null });
  });

  it('el timeout y el error de red no lanzan: devuelven su motivo', async () => {
    const timeout = Object.assign(new Error('aborted'), { name: 'TimeoutError' });
    expect(await enviarPlantilla(W, MENSAJE, jest.fn().mockRejectedValue(timeout))).toEqual({ ok: false, motivo: 'timeout', estado: null, metaCodigo: null });
    expect(await enviarPlantilla(W, MENSAJE, jest.fn().mockRejectedValue(new TypeError('fetch failed')))).toEqual({ ok: false, motivo: 'red', estado: null, metaCodigo: null });
  });

  it('describirFallo da el texto del log sin datos del mensaje', () => {
    expect(describirFallo({ ok: false, motivo: 'http', estado: 400, metaCodigo: 131026 })).toBe('400 (meta 131026)');
    expect(describirFallo({ ok: false, motivo: 'http', estado: 503, metaCodigo: null })).toBe('503');
    expect(describirFallo({ ok: false, motivo: 'timeout', estado: null, metaCodigo: null })).toBe('timeout');
    expect(describirFallo({ ok: false, motivo: 'red', estado: null, metaCodigo: null })).toBe('red');
  });

  it('enmascarar deja solo los últimos 4 dígitos', () => {
    expect(enmascarar('8711234567')).toBe('••• ••• 4567');
  });
});

describe('enviarPlantilla no filtra secretos al log (spec 021, T-1)', () => {
  const METODOS_CONSOLA = ['log', 'info', 'warn', 'error', 'debug'] as const;
  const METODOS_LOGGER = ['log', 'warn', 'error', 'debug', 'verbose', 'fatal'] as const;
  let espias: jest.SpyInstance[] = [];
  beforeEach(() => {
    espias = [
      ...METODOS_CONSOLA.map((k) => jest.spyOn(console, k).mockImplementation()),
      ...METODOS_LOGGER.map((k) => jest.spyOn(Logger.prototype, k).mockImplementation()),
      ...METODOS_LOGGER.map((k) => jest.spyOn(Logger, k).mockImplementation()),
    ];
  });
  afterEach(() => espias.forEach((s) => s.mockRestore()));
  // Un Error se serializa como `{}` con JSON.stringify: se mira su mensaje y su pila, que es donde se colaría un secreto.
  const texto = (x: unknown): string => (typeof x === 'string' ? x : x instanceof Error ? `${x.message}\n${x.stack ?? ''}` : (JSON.stringify(x) ?? ''));
  const escrito = () => espias.flatMap((s) => s.mock.calls.flat().map(texto)).join('\n');

  it.each([
    ['exitoso', () => jest.fn().mockResolvedValue(respuesta(200, { messages: [{ id: 'wamid.abc' }] }))],
    ['fallido por Meta', () => jest.fn().mockResolvedValue(respuesta(400, { error: { code: 131026, message: 'token-de-prueba +528711234567' } }))],
    ['fallido por red', () => jest.fn().mockRejectedValue(new TypeError('fetch failed token-de-prueba'))],
  ])('envío %s: ni el token ni un celular completo llegan a console ni al Logger', async (_caso, pedir) => {
    await enviarPlantilla(W, MENSAJE, pedir());
    const texto = escrito();
    expect(texto).not.toContain('token-de-prueba');
    expect(texto).not.toMatch(/\d{10}/);
  });
});
