import { cargarConfig } from './config';

const base = {
  APP_ENV: 'development',
  DATABASE_URL: 'postgres://app:x@localhost:5432/keyloop',
  DATABASE_URL_MIGRACIONES: 'postgres://owner:x@localhost:5432/keyloop',
  APP_ORIGEN: 'http://localhost:5173',
};

describe('cargarConfig', () => {
  it('acepta un entorno válido y usa el puerto 3000 por omisión', () => {
    const c = cargarConfig(base);
    expect(c.puerto).toBe(3000);
    expect(c.appOrigen).toBe('http://localhost:5173');
  });

  it('la sesión dura 4 h de inactividad y 14 h como máximo, y es configurable', () => {
    expect(cargarConfig(base)).toMatchObject({ sesionInactividadHoras: 4, sesionVidaMaximaHoras: 14 });
    expect(cargarConfig({ ...base, SESION_INACTIVIDAD_HORAS: '2', SESION_VIDA_MAXIMA_HORAS: '10' })).toMatchObject({ sesionInactividadHoras: 2, sesionVidaMaximaHoras: 10 });
    expect(() => cargarConfig({ ...base, SESION_VIDA_MAXIMA_HORAS: '0' })).toThrow(/SESION_VIDA_MAXIMA_HORAS/);
  });

  it('falla juntando todos los problemas', () => {
    expect(() => cargarConfig({ APP_ENV: 'otro' })).toThrow(/APP_ENV.*DATABASE_URL.*APP_ORIGEN/s);
  });

  it('rechaza un APP_ORIGEN con ruta', () => {
    expect(() => cargarConfig({ ...base, APP_ORIGEN: 'http://x.test/app' })).toThrow(/APP_ORIGEN/);
  });

  it('KEYLOOP_HOY se respeta fuera de producción', () => {
    expect(cargarConfig({ ...base, KEYLOOP_HOY: '2026-12-05' }).keyloopHoy).toBe('2026-12-05');
  });

  it('KEYLOOP_HOY se ignora en producción', () => {
    expect(cargarConfig({ ...base, APP_ENV: 'production', KEYLOOP_HOY: '2026-12-05' }).keyloopHoy).toBeUndefined();
  });

  it('rechaza un KEYLOOP_HOY mal formado', () => {
    expect(() => cargarConfig({ ...base, KEYLOOP_HOY: '5/12/2026' })).toThrow(/KEYLOOP_HOY/);
  });

  describe('app de residentes (spec 002, AC-R9)', () => {
    const produccion = { ...base, APP_ENV: 'production' };

    it('el interruptor está apagado por omisión, también en producción', () => {
      expect(cargarConfig(base)).toMatchObject({ residentesHabilitado: false, codigoModo: 'registro', confiarProxies: 0 });
      expect(cargarConfig(produccion)).toMatchObject({ residentesHabilitado: false, codigoModo: null });
    });

    it('producción con el modo "registro" (el código en el log) no arranca', () => {
      expect(() => cargarConfig({ ...produccion, CODIGO_MODO: 'registro' })).toThrow(/Configuración inválida: CODIGO_MODO/);
    });

    it('producción con RESIDENTES_HABILITADO=true no arranca sin CODIGO_MODO=whatsapp (spec 020, H6, AC-9)', () => {
      expect(() => cargarConfig({ ...produccion, RESIDENTES_HABILITADO: 'true' })).toThrow(/RESIDENTES_HABILITADO: en producción exige CODIGO_MODO=whatsapp/);
      expect(() => cargarConfig({ ...produccion, RESIDENTES_HABILITADO: 'true', CODIGO_MODO: 'registro' })).toThrow(/CODIGO_MODO.*RESIDENTES_HABILITADO/);
    });

    const WHATSAPP = { CODIGO_MODO: 'whatsapp', WHATSAPP_TOKEN: 'token-de-prueba', WHATSAPP_NUMERO_ID: '123456789', WHATSAPP_PLANTILLA: 'codigo_acceso' };

    it('CODIGO_MODO=whatsapp exige token, número y plantilla, en cualquier entorno (AC-9)', () => {
      expect(() => cargarConfig({ ...produccion, RESIDENTES_HABILITADO: 'true', CODIGO_MODO: 'whatsapp' })).toThrow(/WHATSAPP_TOKEN, WHATSAPP_NUMERO_ID, WHATSAPP_PLANTILLA: CODIGO_MODO=whatsapp las exige/);
      expect(() => cargarConfig({ ...base, ...WHATSAPP, WHATSAPP_PLANTILLA: undefined })).toThrow(/WHATSAPP_PLANTILLA: CODIGO_MODO=whatsapp/);
      expect(() => cargarConfig({ ...base, ...WHATSAPP, WHATSAPP_NUMERO_ID: 'abc' })).toThrow(/WHATSAPP_NUMERO_ID/);
    });

    it('producción arranca con residentes encendido y WhatsApp completo; idioma y versión tienen valor por omisión (AC-9)', () => {
      expect(cargarConfig({ ...produccion, RESIDENTES_HABILITADO: 'true', ...WHATSAPP })).toMatchObject({
        residentesHabilitado: true,
        codigoModo: 'whatsapp',
        whatsapp: { token: 'token-de-prueba', numeroId: '123456789', plantilla: 'codigo_acceso', idioma: 'es_MX', version: 'v21.0' },
      });
      expect(cargarConfig({ ...base, ...WHATSAPP, WHATSAPP_IDIOMA: 'es', WHATSAPP_VERSION: 'v22.0' }).whatsapp).toMatchObject({ idioma: 'es', version: 'v22.0' });
      expect(cargarConfig(base).whatsapp).toBeNull();
    });

    it('WHATSAPP_TOKEN y WHATSAPP_NUMERO_ID se cargan sin CODIGO_MODO=whatsapp (spec 021); la plantilla del código es opcional ahí', () => {
      const c = cargarConfig({ ...produccion, WHATSAPP_TOKEN: 'token-de-prueba', WHATSAPP_NUMERO_ID: '123456789' });
      expect(c.codigoModo).toBeNull();
      expect(c.whatsapp).toEqual({ token: 'token-de-prueba', numeroId: '123456789', idioma: 'es_MX', version: 'v21.0' });
      expect(cargarConfig({ ...base, WHATSAPP_TOKEN: 'token-de-prueba' }).whatsapp).toBeNull();
    });

    it('sesión web del residente: 7 días sin uso y 30 de vida máxima por omisión, configurables en días (AC-16)', () => {
      expect(cargarConfig(base).residenteSesion).toEqual({ inactividadDias: 7, vidaMaximaDias: 30 });
      expect(cargarConfig({ ...base, RESIDENTE_SESION_INACTIVIDAD_DIAS: '3', RESIDENTE_SESION_VIDA_MAXIMA_DIAS: '10' }).residenteSesion).toEqual({ inactividadDias: 3, vidaMaximaDias: 10 });
      expect(() => cargarConfig({ ...base, RESIDENTE_SESION_INACTIVIDAD_DIAS: '0' })).toThrow(/RESIDENTE_SESION_INACTIVIDAD_DIAS/);
      expect(() => cargarConfig({ ...base, RESIDENTE_SESION_INACTIVIDAD_DIAS: '40' })).toThrow(/no puede ser mayor/);
    });

    it('en desarrollo se enciende con RESIDENTES_HABILITADO=true, CODIGO_MODO=registro y los saltos de proxy', () => {
      expect(cargarConfig({ ...base, RESIDENTES_HABILITADO: 'true', CODIGO_MODO: 'registro', CONFIAR_PROXIES: '2' })).toMatchObject({ residentesHabilitado: true, codigoModo: 'registro', confiarProxies: 2 });
    });

    it('rechaza valores que no son los del contrato', () => {
      expect(() => cargarConfig({ ...base, RESIDENTES_HABILITADO: 'si' })).toThrow(/RESIDENTES_HABILITADO/);
      expect(() => cargarConfig({ ...base, CODIGO_MODO: 'correo' })).toThrow(/CODIGO_MODO/);
      expect(() => cargarConfig({ ...base, CODIGO_MODO: 'sms' })).toThrow(/CODIGO_MODO/);
      expect(() => cargarConfig({ ...base, CONFIAR_PROXIES: 'dos' })).toThrow(/CONFIAR_PROXIES/);
    });
  });

  describe('recordatorios por WhatsApp (spec 021, AC-12)', () => {
    const produccion = { ...base, APP_ENV: 'production' };
    const COMPLETO = { WHATSAPP_TOKEN: 'token-de-prueba', WHATSAPP_NUMERO_ID: '123456789', WHATSAPP_PLANTILLA_VENCE: 'recordatorio_vence', WHATSAPP_PLANTILLA_VENCE_CON_ADEUDO: 'recordatorio_vence_con_adeudo', WHATSAPP_PLANTILLA_PLAZO: 'recordatorio_plazo' };

    it('están apagados por omisión, también en producción', () => {
      expect(cargarConfig(base).recordatorios).toEqual({ modo: 'apagado', plantillaVence: null, plantillaVenceConAdeudo: null, plantillaPlazo: null });
      expect(cargarConfig(produccion).recordatorios.modo).toBe('apagado');
    });

    it('producción con el modo "registro" no arranca; en desarrollo sí', () => {
      expect(() => cargarConfig({ ...produccion, RECORDATORIOS_MODO: 'registro' })).toThrow(/Configuración inválida: RECORDATORIOS_MODO: el modo "registro"/);
      expect(cargarConfig({ ...base, RECORDATORIOS_MODO: 'registro' }).recordatorios.modo).toBe('registro');
    });

    it('RECORDATORIOS_MODO=whatsapp no arranca sin token, número o cualquiera de las tres plantillas', () => {
      expect(() => cargarConfig({ ...produccion, RECORDATORIOS_MODO: 'whatsapp' })).toThrow(
        /WHATSAPP_TOKEN, WHATSAPP_NUMERO_ID, WHATSAPP_PLANTILLA_VENCE, WHATSAPP_PLANTILLA_VENCE_CON_ADEUDO, WHATSAPP_PLANTILLA_PLAZO: RECORDATORIOS_MODO=whatsapp las exige/,
      );
      expect(() => cargarConfig({ ...produccion, RECORDATORIOS_MODO: 'whatsapp', ...COMPLETO, WHATSAPP_PLANTILLA_VENCE_CON_ADEUDO: undefined })).toThrow(/^Configuración inválida: WHATSAPP_PLANTILLA_VENCE_CON_ADEUDO: RECORDATORIOS_MODO/);
      expect(() => cargarConfig({ ...produccion, RECORDATORIOS_MODO: 'whatsapp', ...COMPLETO, WHATSAPP_TOKEN: undefined })).toThrow(/^Configuración inválida: WHATSAPP_TOKEN: RECORDATORIOS_MODO/);
      expect(() => cargarConfig({ ...produccion, RECORDATORIOS_MODO: 'whatsapp', ...COMPLETO, WHATSAPP_PLANTILLA_PLAZO: undefined })).toThrow(/WHATSAPP_PLANTILLA_PLAZO: RECORDATORIOS_MODO/);
      expect(() => cargarConfig({ ...produccion, RECORDATORIOS_MODO: 'whatsapp', ...COMPLETO, WHATSAPP_PLANTILLA_VENCE: undefined })).toThrow(/WHATSAPP_PLANTILLA_VENCE: RECORDATORIOS_MODO/);
    });

    it('producción arranca con WhatsApp completo, sin depender de CODIGO_MODO ni de los residentes', () => {
      const c = cargarConfig({ ...produccion, RECORDATORIOS_MODO: 'whatsapp', ...COMPLETO });
      expect(c).toMatchObject({
        codigoModo: null,
        residentesHabilitado: false,
        whatsapp: { token: 'token-de-prueba', numeroId: '123456789', idioma: 'es_MX', version: 'v21.0' },
        recordatorios: { modo: 'whatsapp', plantillaVence: 'recordatorio_vence', plantillaVenceConAdeudo: 'recordatorio_vence_con_adeudo', plantillaPlazo: 'recordatorio_plazo' },
      });
    });

    it('rechaza modos y nombres de plantilla fuera del contrato', () => {
      expect(() => cargarConfig({ ...base, RECORDATORIOS_MODO: 'sms' })).toThrow(/RECORDATORIOS_MODO/);
      expect(() => cargarConfig({ ...base, WHATSAPP_PLANTILLA_VENCE: 'Recordatorio Vence' })).toThrow(/WHATSAPP_PLANTILLA_VENCE/);
    });
  });

  describe('bot de WhatsApp (spec 022, T-1)', () => {
    const H1 = 'a'.repeat(64);
    const H2 = 'b'.repeat(64);

    it('apagado por omisión, sin tokens ni secreto', () => {
      expect(cargarConfig(base).bot).toEqual({ modo: 'apagado', tokens: [], appSecret: null });
    });

    it('activo exige BOT_TOKENS_SHA256; en producción también WHATSAPP_APP_SECRET', () => {
      expect(() => cargarConfig({ ...base, BOT_MODO: 'activo' })).toThrow(/BOT_TOKENS_SHA256: BOT_MODO=activo la exige/);
      expect(cargarConfig({ ...base, BOT_MODO: 'activo', BOT_TOKENS_SHA256: H1 }).bot).toMatchObject({ modo: 'activo', appSecret: null });
      const prod = { ...base, APP_ENV: 'production', BOT_MODO: 'activo', BOT_TOKENS_SHA256: H1 };
      expect(() => cargarConfig(prod)).toThrow(/WHATSAPP_APP_SECRET: en producción BOT_MODO=activo la exige/);
      expect(cargarConfig({ ...prod, WHATSAPP_APP_SECRET: 'secreto-de-prueba' }).bot.appSecret).toBe('secreto-de-prueba');
    });

    it('dos tokens para rotar, cada uno con todos los alcances o solo los que diga', () => {
      expect(cargarConfig({ ...base, BOT_TOKENS_SHA256: `${H1},${H2}@entrantes+avisos` }).bot.tokens).toEqual([
        { sha256: H1, alcances: ['entrantes', 'avisos', 'notificaciones', 'medios'] },
        { sha256: H2, alcances: ['entrantes', 'avisos'] },
      ]);
    });

    it('rechaza hashes mal formados, tres tokens, alcances desconocidos y modos raros', () => {
      expect(() => cargarConfig({ ...base, BOT_TOKENS_SHA256: 'abc' })).toThrow(/BOT_TOKENS_SHA256/);
      expect(() => cargarConfig({ ...base, BOT_TOKENS_SHA256: `${H1},${H2},${'c'.repeat(64)}` })).toThrow(/BOT_TOKENS_SHA256/);
      expect(() => cargarConfig({ ...base, BOT_TOKENS_SHA256: `${H1}@pagos` })).toThrow(/alcance desconocido: pagos/);
      expect(() => cargarConfig({ ...base, BOT_TOKENS_SHA256: `${H1},${H1}` })).toThrow(/el mismo/);
      expect(() => cargarConfig({ ...base, BOT_MODO: 'si' })).toThrow(/BOT_MODO/);
    });
  });
});

