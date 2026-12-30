import { type SmtpFalso, smtpFalso, TARDA_MUDO_MS } from '../../test/smtp-falso';
import { type ConfigCorreo, type Correo, enviarCorreo } from './correo';

/** El cliente de correo contra un SMTP falso local (spec 051, E4). Todo es inventado. */
describe('enviarCorreo', () => {
  let s: SmtpFalso;
  let c: ConfigCorreo;
  const CLAVE = 'clave inventada';
  const m: Correo = { para: 'vecina@example.com', asunto: 'Prueba', texto: 'Hola', html: '<p>Hola</p>' };
  const enviar = (cambios: Partial<ConfigCorreo> = {}, opciones: { ca?: string; plazoMs?: number } = {}) => enviarCorreo({ ...c, ...cambios }, m, { ca: s.ca, ...opciones });

  beforeAll(async () => {
    s = await smtpFalso();
  });
  beforeEach(() => {
    s.comportamiento = {};
    s.mensajes.length = 0;
    s.autenticaciones.length = 0;
    c = { host: '127.0.0.1', puerto: s.puerto, tlsDirecto: false, usuario: 'avisos@example.com', clave: CLAVE, remitente: 'avisos@example.com', responderA: 'oficina@example.com' };
  });
  afterAll(() => s.cerrar());

  it('con STARTTLS manda de InnovAccess, a una sola dirección, con responder-a, y la contraseña solo va cifrada', async () => {
    expect(await enviar()).toEqual({ ok: true });
    expect(s.autenticaciones).toEqual([{ cifrado: true, usuario: 'avisos@example.com', clave: CLAVE }]);
    expect(s.mensajes).toHaveLength(1);
    expect(s.mensajes[0]).toMatchObject({ de: 'avisos@example.com', para: ['vecina@example.com'] });
    expect(s.mensajes[0].datos).toMatch(/^From: InnovAccess <avisos@example\.com>$/m);
    expect(s.mensajes[0].datos).toMatch(/^Reply-To: oficina@example\.com$/m);
  });

  it('con TLS desde el inicio (465) también manda', async () => {
    s.comportamiento = { tlsDirecto: true };
    expect(await enviar({ tlsDirecto: true })).toEqual({ ok: true });
    expect(s.mensajes).toHaveLength(1);
  });

  it('sin STARTTLS no manda ni entrega la contraseña', async () => {
    s.comportamiento = { sinStartTls: true };
    expect(await enviar()).toMatchObject({ ok: false });
    expect(s.autenticaciones).toEqual([]);
    expect(s.mensajes).toEqual([]);
  });

  it('con un certificado que no es de confianza no manda', async () => {
    expect(await enviarCorreo(c, m)).toMatchObject({ ok: false });
    expect(s.autenticaciones).toEqual([]);
    expect(s.mensajes).toEqual([]);
  });

  it('un destinatario con comas no se vuelve una lista', async () => {
    await enviarCorreo(c, { ...m, para: 'una@example.com, otra@example.com' }, { ca: s.ca });
    expect(s.mensajes.flatMap((x) => x.para).filter((x) => x === 'una@example.com' || x === 'otra@example.com')).toEqual([]);
  });

  it.each([
    ['sin STARTTLS', { sinStartTls: true }, {}],
    ['con la contraseña rechazada', { rechazaClave: true }, {}],
    ['sin nadie escuchando', {}, { puerto: 1 }],
  ])('%s es seguro que no salió', async (_, comportamiento, cambios) => {
    s.comportamiento = comportamiento;
    expect(await enviar(cambios)).toMatchObject({ ok: false, noSalio: true });
    expect(s.mensajes).toEqual([]);
  });

  it('con un certificado que no es de confianza es seguro que no salió', async () => {
    expect(await enviarCorreo(c, m)).toMatchObject({ ok: false, noSalio: true });
  });

  it('si el servidor corta con el mensaje ya recibido, no se da por no enviado', async () => {
    s.comportamiento = { cortaTrasDatos: true };
    expect(await enviar()).toMatchObject({ ok: false, noSalio: false });
    expect(s.mensajes).toHaveLength(1);
  });

  it.each(['EHLO', 'STARTTLS', 'AUTH', 'MAIL', 'RCPT', 'DATA'] as const)('mudo en %s: corta, es seguro que no salió, cierra la conexión y no sale tarde', async (mudo) => {
    s.comportamiento = { mudo };
    expect(await enviar({}, { plazoMs: 400 })).toEqual({ ok: false, motivo: 'EABORT', noSalio: true });
    // Pasa el momento en que el servidor por fin contesta.
    await new Promise((r) => setTimeout(r, TARDA_MUDO_MS));
    for (let i = 0; i < 100 && s.abiertas() > 0; i++) await new Promise((r) => setTimeout(r, 100));
    expect(s.abiertas()).toBe(0);
    expect(s.mensajes).toEqual([]);
  }, 20_000);

  it('cortado con el mensaje ya transmitido, no se da por no enviado', async () => {
    s.comportamiento = { mudo: 'FIN' };
    expect(await enviar({}, { plazoMs: 400 })).toEqual({ ok: false, motivo: 'EABORT', noSalio: false });
    // El mensaje sí llegó: el servidor lo anota cuando por fin contesta.
    await new Promise((r) => setTimeout(r, TARDA_MUDO_MS));
    expect(s.mensajes).toHaveLength(1);
  }, 20_000);

  it('el motivo de un rechazo no lleva la dirección', async () => {
    s.comportamiento = { rechazaDestino: true };
    expect(await enviar()).toEqual({ ok: false, motivo: 'EENVELOPE (550)', noSalio: false });
  });

  it('pasado el plazo corta, aunque el servidor siga contestando, y no deja la conexión viva', async () => {
    s.comportamiento = { gotea: true };
    const inicio = Date.now();
    expect(await enviar({}, { plazoMs: 700 })).toMatchObject({ ok: false });
    expect(Date.now() - inicio).toBeLessThan(3000);
    for (let i = 0; i < 100 && s.abiertas() > 0; i++) await new Promise((r) => setTimeout(r, 100));
    expect(s.abiertas()).toBe(0);
    expect(s.mensajes).toEqual([]);
  }, 20_000);
});
