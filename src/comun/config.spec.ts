import { AVISO_PRIVACIDAD_VIGENTE } from '../core/aviso-privacidad';
import { TERMINOS_VIGENTES } from '../core/terminos';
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

    it('producción con RESIDENTES_HABILITADO=true no arranca sin un CODIGO_MODO de producción escrito (spec 020, H6, AC-9)', () => {
      expect(() => cargarConfig({ ...produccion, RESIDENTES_HABILITADO: 'true' })).toThrow(/RESIDENTES_HABILITADO: en producción exige CODIGO_MODO=whatsapp/);
      expect(() => cargarConfig({ ...produccion, RESIDENTES_HABILITADO: 'true', CODIGO_MODO: 'registro' })).toThrow(/CODIGO_MODO.*RESIDENTES_HABILITADO/);
    });

    const AVISO_DEFINITIVO = { version: '2027-01-01', sha256: 'a'.repeat(64), borrador: false };
    /** Spec 025 (T-5): con el portal encendido en producción, también los términos del portal tienen que ser definitivos. */
    const TERMINOS_PORTAL_DEFINITIVOS = { version: '2027-01-01', sha256: 'b'.repeat(64), borrador: false };

    it('spec 023 (AC-11): producción con residentes encendido no arranca si el aviso de privacidad vigente es borrador; en dev sí', () => {
      const encendida = { ...produccion, RESIDENTES_HABILITADO: 'true', CODIGO_MODO: 'whatsapp', CONFIAR_PROXIES: '2', WHATSAPP_TOKEN: 't', WHATSAPP_NUMERO_ID: '123456789', WHATSAPP_PLANTILLA: 'p' };
      const borrador = { ...AVISO_DEFINITIVO, borrador: true };
      expect(() => cargarConfig(encendida, borrador, TERMINOS_PORTAL_DEFINITIVOS)).toThrow(/RESIDENTES_HABILITADO: en producción exige un aviso de privacidad definitivo \(la versión vigente 2027-01-01 es borrador\)/);
      expect(cargarConfig(encendida, AVISO_DEFINITIVO, TERMINOS_PORTAL_DEFINITIVOS).residentesHabilitado).toBe(true);
      // La constante real ya es definitiva (T-4): producción con el portal encendido arranca con ella (con unos términos del portal definitivos).
      expect(AVISO_PRIVACIDAD_VIGENTE.borrador).toBe(false);
      expect(cargarConfig(encendida, undefined, TERMINOS_PORTAL_DEFINITIVOS).residentesHabilitado).toBe(true);
      // Con el portal apagado, o fuera de producción, el borrador no estorba.
      expect(cargarConfig({ ...produccion }, borrador).residentesHabilitado).toBe(false);
      expect(cargarConfig({ ...base, RESIDENTES_HABILITADO: 'true', CODIGO_MODO: 'registro' }, borrador).residentesHabilitado).toBe(true);
    });

    it('spec 025 (T-5, review #104 B1): producción con residentes encendido no arranca si los términos del portal vigentes son borrador; en dev sí', () => {
      const encendida = { ...produccion, RESIDENTES_HABILITADO: 'true', CODIGO_MODO: 'whatsapp', CONFIAR_PROXIES: '2', WHATSAPP_TOKEN: 't', WHATSAPP_NUMERO_ID: '123456789', WHATSAPP_PLANTILLA: 'p' };
      const borrador = { ...TERMINOS_PORTAL_DEFINITIVOS, borrador: true };
      expect(() => cargarConfig(encendida, AVISO_DEFINITIVO, borrador)).toThrow(/RESIDENTES_HABILITADO: en producción exige unos términos y condiciones definitivos \(la versión vigente 2027-01-01 es borrador\)/);
      expect(cargarConfig(encendida, AVISO_DEFINITIVO, TERMINOS_PORTAL_DEFINITIVOS).residentesHabilitado).toBe(true);
      // Las constantes reales ya son definitivas (spec 055): producción con el portal encendido arranca con ellas.
      expect(TERMINOS_VIGENTES.borrador).toBe(false);
      expect(cargarConfig(encendida).residentesHabilitado).toBe(true);
      // Con el portal apagado, o fuera de producción, el borrador no estorba.
      expect(cargarConfig({ ...produccion }, AVISO_DEFINITIVO, borrador).residentesHabilitado).toBe(false);
      expect(cargarConfig({ ...base, RESIDENTES_HABILITADO: 'true', CODIGO_MODO: 'registro' }, AVISO_DEFINITIVO, borrador).residentesHabilitado).toBe(true);
    });

    const WHATSAPP = { CODIGO_MODO: 'whatsapp', WHATSAPP_TOKEN: 'token-de-prueba', WHATSAPP_NUMERO_ID: '123456789', WHATSAPP_PLANTILLA: 'codigo_acceso' };

    it('CODIGO_MODO=whatsapp exige token, número y plantilla, en cualquier entorno (AC-9)', () => {
      expect(() => cargarConfig({ ...produccion, RESIDENTES_HABILITADO: 'true', CODIGO_MODO: 'whatsapp' })).toThrow(/WHATSAPP_TOKEN, WHATSAPP_NUMERO_ID, WHATSAPP_PLANTILLA: CODIGO_MODO=whatsapp las exige/);
      expect(() => cargarConfig({ ...base, ...WHATSAPP, WHATSAPP_PLANTILLA: undefined })).toThrow(/WHATSAPP_PLANTILLA: CODIGO_MODO=whatsapp/);
      expect(() => cargarConfig({ ...base, ...WHATSAPP, WHATSAPP_NUMERO_ID: 'abc' })).toThrow(/WHATSAPP_NUMERO_ID/);
    });

    it('producción arranca con residentes encendido y WhatsApp completo; idioma y versión tienen valor por omisión (AC-9)', () => {
      expect(cargarConfig({ ...produccion, RESIDENTES_HABILITADO: 'true', CONFIAR_PROXIES: '2', ...WHATSAPP }, AVISO_DEFINITIVO, TERMINOS_PORTAL_DEFINITIVOS)).toMatchObject({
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

    it('sesión del residente: 7 días sin uso y 30 de vida máxima por omisión, configurables en días (AC-16)', () => {
      expect(cargarConfig(base).residenteSesion).toEqual({ inactividadDias: 7, vidaMaximaDias: 30 });
      expect(cargarConfig({ ...base, RESIDENTE_SESION_INACTIVIDAD_DIAS: '3', RESIDENTE_SESION_VIDA_MAXIMA_DIAS: '10' }).residenteSesion).toEqual({ inactividadDias: 3, vidaMaximaDias: 10 });
      expect(() => cargarConfig({ ...base, RESIDENTE_SESION_INACTIVIDAD_DIAS: '0' })).toThrow(/RESIDENTE_SESION_INACTIVIDAD_DIAS/);
      expect(() => cargarConfig({ ...base, RESIDENTE_SESION_INACTIVIDAD_DIAS: '40' })).toThrow(/no puede ser mayor/);
    });

    it('en desarrollo se enciende con RESIDENTES_HABILITADO=true, CODIGO_MODO=registro y los saltos de proxy', () => {
      expect(cargarConfig({ ...base, RESIDENTES_HABILITADO: 'true', CODIGO_MODO: 'registro', CONFIAR_PROXIES: '2' })).toMatchObject({ residentesHabilitado: true, codigoModo: 'registro', confiarProxies: 2 });
    });

    it('spec 031 (AC-1): sin CODIGO_MODO el modo nunca es "ninguno", en ningún ambiente', () => {
      for (const APP_ENV of ['development', 'test', 'production']) {
        for (const RESIDENTES_HABILITADO of [undefined, 'true', 'false']) {
          const env = { ...base, APP_ENV, ...(RESIDENTES_HABILITADO ? { RESIDENTES_HABILITADO } : {}) };
          if (APP_ENV === 'production' && RESIDENTES_HABILITADO === 'true') continue; // no arranca por otra regla (H6)
          expect(cargarConfig(env).codigoModo).not.toBe('ninguno');
        }
      }
    });

    it('spec 031 (AC-1): CODIGO_MODO=ninguno se acepta fuera de producción, y solo con esa variable explícita', () => {
      expect(cargarConfig({ ...base, RESIDENTES_HABILITADO: 'true', CODIGO_MODO: 'ninguno' })).toMatchObject({ residentesHabilitado: true, codigoModo: 'ninguno' });
      expect(cargarConfig({ ...base, APP_ENV: 'test', CODIGO_MODO: 'ninguno' }).codigoModo).toBe('ninguno');
    });

    it('spec 031: producción arranca con CODIGO_MODO=ninguno escrito, con el portal encendido o apagado, sin WhatsApp y con los pagos en línea apagados', () => {
      const encendida = { ...produccion, RESIDENTES_HABILITADO: 'true', CODIGO_MODO: 'ninguno', CONFIAR_PROXIES: '2' };
      expect(cargarConfig(encendida)).toMatchObject({ residentesHabilitado: true, codigoModo: 'ninguno', whatsapp: null, pagosEnLinea: { modo: 'apagado', pagar: false } });
      expect(cargarConfig({ ...produccion, CODIGO_MODO: 'ninguno' })).toMatchObject({ residentesHabilitado: false, codigoModo: 'ninguno' });
      // Los textos en borrador siguen impidiendo encender
      expect(() => cargarConfig(encendida, { ...AVISO_DEFINITIVO, borrador: true })).toThrow(/aviso de privacidad definitivo/);
      expect(() => cargarConfig(encendida, undefined, { ...TERMINOS_PORTAL_DEFINITIVOS, borrador: true })).toThrow(/términos y condiciones definitivos/);
    });

    it('spec 055: producción con el portal encendido no arranca sin CONFIAR_PROXIES o en 0, en los dos modos; apagado arranca igual', () => {
      for (const modo of [{ CODIGO_MODO: 'ninguno' }, WHATSAPP]) {
        const encendida = { ...produccion, RESIDENTES_HABILITADO: 'true', ...modo };
        for (const v of [undefined, '0']) expect(() => cargarConfig({ ...encendida, CONFIAR_PROXIES: v })).toThrow(/CONFIAR_PROXIES: .*portal de residentes.*límites por IP.*2/);
        expect(cargarConfig({ ...encendida, CONFIAR_PROXIES: '1' })).toMatchObject({ residentesHabilitado: true, confiarProxies: 1 });
        for (const v of [undefined, '0']) expect(cargarConfig({ ...encendida, RESIDENTES_HABILITADO: 'false', CONFIAR_PROXIES: v })).toMatchObject({ residentesHabilitado: false, confiarProxies: 0 });
      }
      expect(cargarConfig({ ...base, RESIDENTES_HABILITADO: 'true', CODIGO_MODO: 'ninguno' }).confiarProxies).toBe(0); // fuera de producción no hace falta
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

  describe('pago en línea con Openpay (spec 020 F2, AC-18, S2)', () => {
    const HASH = 'a'.repeat(64);
    const LLAVES = {
      OPENPAY_MERCHANT_ID: 'mzdtln0bmtms6o3kck8f', OPENPAY_LLAVE_PRIVADA: 'sk_0123456789abcdef0123456789abcdef', OPENPAY_WEBHOOK_USUARIO: 'openpay-webhook', OPENPAY_WEBHOOK_CLAVE_SHA256: HASH,
    };
    const WEBHOOK = { usuario: 'openpay-webhook', clavesSha256: [HASH] };
    const produccion = { ...base, APP_ENV: 'production' };
    /** T-2b: producción con el pago encendido exige términos definitivos; los casos de producción que no prueban eso pasan unos. */
    const TERMINOS_DEFINITIVOS = { version: '2027-01-01', sha256: 'c'.repeat(64), borrador: false };

    it('apagado por omisión y sin credenciales; las llaves sueltas no lo encienden', () => {
      expect(cargarConfig(base).pagosEnLinea).toEqual({ modo: 'apagado', openpay: null, webhook: null, pagar: false });
      expect(cargarConfig({ ...base, ...LLAVES }).pagosEnLinea).toEqual({ modo: 'apagado', openpay: null, webhook: null, pagar: false });
      expect(cargarConfig({ ...produccion, ...LLAVES }).pagosEnLinea).toEqual({ modo: 'apagado', openpay: null, webhook: null, pagar: false });
    });

    it('sandbox fuera de producción y produccion en producción, con sus credenciales', () => {
      expect(cargarConfig({ ...base, PAGOS_EN_LINEA_MODO: 'sandbox', ...LLAVES }).pagosEnLinea).toEqual({ modo: 'sandbox', openpay: { modo: 'sandbox', merchantId: LLAVES.OPENPAY_MERCHANT_ID, llavePrivada: LLAVES.OPENPAY_LLAVE_PRIVADA }, webhook: WEBHOOK, pagar: true });
      expect(cargarConfig({ ...base, APP_ENV: 'test', PAGOS_EN_LINEA_MODO: 'sandbox', ...LLAVES }).pagosEnLinea.modo).toBe('sandbox');
      expect(cargarConfig({ ...produccion, PAGOS_EN_LINEA_MODO: 'produccion', ...LLAVES }, AVISO_PRIVACIDAD_VIGENTE, TERMINOS_DEFINITIVOS).pagosEnLinea).toEqual({ modo: 'produccion', openpay: { modo: 'produccion', merchantId: LLAVES.OPENPAY_MERCHANT_ID, llavePrivada: LLAVES.OPENPAY_LLAVE_PRIVADA }, webhook: WEBHOOK, pagar: true });
    });

    it('AC-18 / S2: producción con sandbox no arranca, y dev o test con produccion tampoco', () => {
      expect(() => cargarConfig({ ...produccion, PAGOS_EN_LINEA_MODO: 'sandbox', ...LLAVES })).toThrow(/^Configuración inválida: PAGOS_EN_LINEA_MODO: producción no usa el sandbox/);
      for (const APP_ENV of ['development', 'test']) {
        expect(() => cargarConfig({ ...base, APP_ENV, PAGOS_EN_LINEA_MODO: 'produccion', ...LLAVES })).toThrow(new RegExp(`^Configuración inválida: PAGOS_EN_LINEA_MODO: el modo "produccion" solo se permite con APP_ENV=production \\(aquí ${APP_ENV}`));
      }
    });

    it('AC-18: un modo activo sin llaves no arranca, y el error nunca lleva el valor de la llave', () => {
      expect(() => cargarConfig({ ...base, PAGOS_EN_LINEA_MODO: 'sandbox' })).toThrow(/^Configuración inválida: OPENPAY_MERCHANT_ID, OPENPAY_LLAVE_PRIVADA, OPENPAY_WEBHOOK_USUARIO, OPENPAY_WEBHOOK_CLAVE_SHA256: PAGOS_EN_LINEA_MODO=sandbox las exige$/);
      // T-3: el webhook también; sin su Basic, el modo activo no arranca (en ningún ambiente).
      expect(() => cargarConfig({ ...base, PAGOS_EN_LINEA_MODO: 'sandbox', ...LLAVES, OPENPAY_WEBHOOK_CLAVE_SHA256: undefined })).toThrow(/^Configuración inválida: OPENPAY_WEBHOOK_CLAVE_SHA256: PAGOS_EN_LINEA_MODO=sandbox las exige$/);
      expect(() => cargarConfig({ ...produccion, PAGOS_EN_LINEA_MODO: 'produccion', ...LLAVES, OPENPAY_WEBHOOK_USUARIO: undefined }, AVISO_PRIVACIDAD_VIGENTE, TERMINOS_DEFINITIVOS)).toThrow(/^Configuración inválida: OPENPAY_WEBHOOK_USUARIO: PAGOS_EN_LINEA_MODO=produccion las exige$/);
      expect(() => cargarConfig({ ...produccion, PAGOS_EN_LINEA_MODO: 'produccion', ...LLAVES, OPENPAY_LLAVE_PRIVADA: undefined }, AVISO_PRIVACIDAD_VIGENTE, TERMINOS_DEFINITIVOS)).toThrow(/^Configuración inválida: OPENPAY_LLAVE_PRIVADA: PAGOS_EN_LINEA_MODO=produccion las exige$/);
      const mala = 'pk_llave_publica_que_no_va_aqui_123456';
      let mensaje = '';
      try {
        cargarConfig({ ...base, PAGOS_EN_LINEA_MODO: 'sandbox', ...LLAVES, OPENPAY_LLAVE_PRIVADA: mala });
      } catch (e) {
        mensaje = (e as Error).message;
      }
      expect(mensaje).toMatch(/OPENPAY_LLAVE_PRIVADA: debe ser una llave privada de Openpay/);
      expect(mensaje).not.toContain(mala);
    });

    it('T-2b (review #93, discriminante): términos en borrador en producción apagan solo el Pagar (pagar = false); el arranque, las llaves y el webhook siguen', () => {
      const borrador = { ...TERMINOS_DEFINITIVOS, borrador: true };
      // Producción con el pago encendido y términos en borrador: arranca, con las llaves y el webhook (confirmaciones y reembolsos vivos).
      const c = cargarConfig({ ...produccion, PAGOS_EN_LINEA_MODO: 'produccion', ...LLAVES }, AVISO_PRIVACIDAD_VIGENTE, borrador);
      expect(c.pagosEnLinea).toEqual({ modo: 'produccion', openpay: expect.objectContaining({ modo: 'produccion' }), webhook: WEBHOOK, pagar: false });
      // La constante real ya es definitiva (spec 055): producción encendida arranca con Pagar.
      expect(TERMINOS_VIGENTES.borrador).toBe(false);
      expect(cargarConfig({ ...produccion, PAGOS_EN_LINEA_MODO: 'produccion', ...LLAVES }).pagosEnLinea.pagar).toBe(true);
      // Con términos definitivos, Pagar se enciende; fuera de producción el borrador no estorba (sandbox con el texto de ejemplo).
      expect(cargarConfig({ ...produccion, PAGOS_EN_LINEA_MODO: 'produccion', ...LLAVES }, AVISO_PRIVACIDAD_VIGENTE, TERMINOS_DEFINITIVOS).pagosEnLinea.pagar).toBe(true);
      expect(cargarConfig({ ...base, PAGOS_EN_LINEA_MODO: 'sandbox', ...LLAVES }, AVISO_PRIVACIDAD_VIGENTE, borrador).pagosEnLinea.pagar).toBe(true);
      // Producción de hoy (sin PAGOS_EN_LINEA_MODO): sin cambios.
      expect(cargarConfig({ ...produccion }).pagosEnLinea).toEqual({ modo: 'apagado', openpay: null, webhook: null, pagar: false });
    });

    it('S2: no existe variable que cambie el host; un modo desconocido no arranca', () => {
      expect(() => cargarConfig({ ...base, PAGOS_EN_LINEA_MODO: 'local', ...LLAVES })).toThrow(/PAGOS_EN_LINEA_MODO/);
      const c = cargarConfig({ ...base, PAGOS_EN_LINEA_MODO: 'sandbox', ...LLAVES, OPENPAY_URL: 'https://otro.example', OPENPAY_HOST: 'otro.example' });
      expect(Object.keys(c.pagosEnLinea.openpay ?? {}).sort()).toEqual(['llavePrivada', 'merchantId', 'modo']);
    });

    it('S8: la clave del webhook se configura como uno o dos SHA-256 (para rotar); nunca en claro', () => {
      const dos = `${HASH},${'b'.repeat(64)}`;
      expect(cargarConfig({ ...base, PAGOS_EN_LINEA_MODO: 'sandbox', ...LLAVES, OPENPAY_WEBHOOK_CLAVE_SHA256: dos }).pagosEnLinea.webhook).toEqual({ usuario: 'openpay-webhook', clavesSha256: [HASH, 'b'.repeat(64)] });
      for (const mala of ['clave-en-claro', 'A'.repeat(64), `${HASH},${HASH},${HASH}`, `${HASH},`]) {
        expect(() => cargarConfig({ ...base, PAGOS_EN_LINEA_MODO: 'sandbox', ...LLAVES, OPENPAY_WEBHOOK_CLAVE_SHA256: mala })).toThrow(/OPENPAY_WEBHOOK_CLAVE_SHA256: debe ser uno o dos SHA-256/);
      }
      expect(() => cargarConfig({ ...base, PAGOS_EN_LINEA_MODO: 'sandbox', ...LLAVES, OPENPAY_WEBHOOK_USUARIO: 'corto' })).toThrow(/OPENPAY_WEBHOOK_USUARIO: debe ser un usuario/);
    });
  });

  it('056 (E5): la llave de la frase del día es uno o dos SHA-256, nunca en claro; sin ella o vacía, apagada en cualquier ambiente', () => {
    const [a, b] = ['a'.repeat(64), 'b'.repeat(64)];
    for (const x of [base, { ...base, APP_ENV: 'production' }]) {
      expect([cargarConfig(x), cargarConfig({ ...x, FRASE_CLAVE_SHA256: '' })].map((c) => c.fraseClavesSha256)).toEqual([null, null]);
      expect([a, `${a},${b}`].map((FRASE_CLAVE_SHA256) => cargarConfig({ ...x, FRASE_CLAVE_SHA256 }).fraseClavesSha256)).toEqual([[a], [a, b]]);
      for (const mala of ['llave-en-claro', 'A'.repeat(64), `${a},`, `${a},${b},${a}`]) expect(() => cargarConfig({ ...x, FRASE_CLAVE_SHA256: mala })).toThrow(/FRASE_CLAVE_SHA256: debe ser uno o dos SHA-256/);
    }
  });

  it('045: en producción, con los documentos encendidos, exige CONFIAR_PROXIES y dice por qué; apagados, arranca como antes', () => {
    const s3 = { DOCUMENTOS_S3_ENDPOINT: 'https://almacen.test', DOCUMENTOS_S3_BUCKET: 'documentos-prueba', DOCUMENTOS_S3_LLAVE_ID: 'id-ficticio', DOCUMENTOS_S3_LLAVE_SECRETA: 'no-es-real' };
    const prod = { ...base, APP_ENV: 'production' };
    for (const v of [undefined, '0']) expect(() => cargarConfig({ ...prod, ...s3, CONFIAR_PROXIES: v })).toThrow(/CONFIAR_PROXIES: .*documentos.*IP.*2/);
    expect(cargarConfig({ ...prod, ...s3, CONFIAR_PROXIES: '2' })).toMatchObject({ confiarProxies: 2, documentos: { bucket: 'documentos-prueba' } });
    expect(cargarConfig(prod)).toMatchObject({ confiarProxies: 0, documentos: null });
    expect(cargarConfig({ ...base, ...s3 }).confiarProxies).toBe(0); // fuera de producción no hace falta
  });

  it('050: exigir los documentos del alta sin `documentosAlta` está apagado por omisión; solo acepta true o false', () => {
    expect(cargarConfig(base).documentosAltaExigir).toBe(false);
    expect(cargarConfig({ ...base, DOCUMENTOS_ALTA_EXIGIR: 'true' }).documentosAltaExigir).toBe(true);
    expect(() => cargarConfig({ ...base, DOCUMENTOS_ALTA_EXIGIR: 'si' } as never)).toThrow(/DOCUMENTOS_ALTA_EXIGIR/);
  });

  it('050 F2: exigir las firmas del alta está apagado por omisión y no depende de la de los documentos; solo acepta true o false', () => {
    expect(cargarConfig({ ...base, DOCUMENTOS_ALTA_EXIGIR: 'true' }).firmasAltaExigir).toBe(false);
    expect(cargarConfig({ ...base, FIRMAS_ALTA_EXIGIR: 'true' })).toMatchObject({ firmasAltaExigir: true, documentosAltaExigir: false });
    expect(() => cargarConfig({ ...base, FIRMAS_ALTA_EXIGIR: 'si' } as never)).toThrow(/FIRMAS_ALTA_EXIGIR/);
  });

  it('045: documentos con las cuatro variables o apagado; a medias no arranca y `memoria` nunca en producción', () => {
    const s3 = { DOCUMENTOS_S3_ENDPOINT: 'https://almacen.test', DOCUMENTOS_S3_BUCKET: 'documentos-prueba', DOCUMENTOS_S3_LLAVE_ID: 'id-ficticio', DOCUMENTOS_S3_LLAVE_SECRETA: 'no-es-real' };
    expect(cargarConfig(base).documentos).toBeNull();
    expect(cargarConfig({ ...base, ...s3 }).documentos).toEqual({ endpoint: 'https://almacen.test', bucket: 'documentos-prueba', llaveId: 'id-ficticio', llaveSecreta: 'no-es-real' });
    expect(() => cargarConfig({ ...base, ...s3, DOCUMENTOS_S3_BUCKET: undefined })).toThrow(/DOCUMENTOS_S3_BUCKET: van las cuatro/);
    expect(() => cargarConfig({ ...base, ...s3, DOCUMENTOS_S3_ENDPOINT: 'http://almacen.test' })).toThrow(/DOCUMENTOS_S3_ENDPOINT/);
    expect(cargarConfig({ ...base, DOCUMENTOS_ALMACEN: 'memoria' }).documentos).toBe('memoria');
    expect(() => cargarConfig({ ...base, APP_ENV: 'production', DOCUMENTOS_ALMACEN: 'memoria' })).toThrow(/DOCUMENTOS_ALMACEN/);
  });

  it('051 E4: el correo va apagado por omisión, aunque haya datos del servidor; `smtp` los exige todos y no muestra valores', () => {
    const smtp = { CORREO_SMTP_HOST: 'smtp.example.com', CORREO_SMTP_PUERTO: '587', CORREO_SMTP_USUARIO: 'avisos@example.com', CORREO_SMTP_CLAVE: 'clave inventada', CORREO_REMITENTE: 'avisos@example.com', CORREO_RESPONDER_A: 'oficina@example.com' };
    expect(cargarConfig(base).correo).toBeNull();
    expect(cargarConfig({ ...base, ...smtp }).correo).toBeNull();
    expect(cargarConfig({ ...base, ...smtp, CORREO_MODO: 'apagado' }).correo).toBeNull();
    expect(cargarConfig({ ...base, ...smtp, CORREO_MODO: 'smtp' }).correo).toEqual({ host: 'smtp.example.com', puerto: 587, tlsDirecto: false, usuario: 'avisos@example.com', clave: 'clave inventada', remitente: 'avisos@example.com', responderA: 'oficina@example.com' });
    expect(cargarConfig({ ...base, ...smtp, CORREO_MODO: 'smtp', CORREO_SMTP_PUERTO: '465' }).correo).toMatchObject({ puerto: 465, tlsDirecto: true });
    expect(() => cargarConfig({ ...base, CORREO_MODO: 'smtp' })).toThrow(/CORREO_SMTP_HOST, CORREO_SMTP_PUERTO, CORREO_SMTP_USUARIO, CORREO_SMTP_CLAVE, CORREO_REMITENTE, CORREO_RESPONDER_A: CORREO_MODO=smtp las exige/);
    for (const v of Object.keys(smtp)) expect(() => cargarConfig({ ...base, ...smtp, CORREO_MODO: 'smtp', [v]: undefined })).toThrow(new RegExp(`${v}: CORREO_MODO=smtp`));
    for (const v of Object.keys(smtp)) {
      expect(() => cargarConfig({ ...base, ...smtp, CORREO_MODO: 'smtp', [v]: '' })).toThrow(new RegExp(`^Configuración inválida: ${v}: CORREO_MODO=smtp las exige$`));
    }
    expect(cargarConfig({ ...base, CORREO_MODO: '', ...Object.fromEntries(Object.keys(smtp).map((v) => [v, ''])) }).correo).toBeNull();
    expect(() => cargarConfig({ ...base, ...smtp, CORREO_MODO: 'registro' })).toThrow(/CORREO_MODO/);
    expect(() => cargarConfig({ ...base, ...smtp, CORREO_MODO: 'smtp', CORREO_SMTP_PUERTO: '25' })).toThrow(/CORREO_SMTP_PUERTO/);
    for (const malo of ['avisos@example.com\r\nBcc: otra@example.com', 'a@example.com,b@example.com', 'InnovAccess <avisos@example.com>']) {
      expect(() => cargarConfig({ ...base, ...smtp, CORREO_MODO: 'smtp', CORREO_REMITENTE: malo })).toThrow(/CORREO_REMITENTE/);
      expect(() => cargarConfig({ ...base, ...smtp, CORREO_MODO: 'smtp', CORREO_RESPONDER_A: malo })).toThrow(/CORREO_RESPONDER_A/);
    }
    try {
      cargarConfig({ ...base, ...smtp, CORREO_MODO: 'smtp', CORREO_SMTP_CLAVE: 'secreta\nsegunda' });
      throw new Error('debió fallar');
    } catch (e) {
      expect((e as Error).message).toContain('CORREO_SMTP_CLAVE');
      expect((e as Error).message).not.toContain('secreta');
    }
  });
});
