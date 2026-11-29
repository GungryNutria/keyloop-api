import { Logger } from '@nestjs/common';
import { enmascarar, enviadorRegistro } from './codigo';
import { enviadorPara } from './residente.module';

describe('código por correo (modo registro)', () => {
  it('enmascara el correo: primer carácter, tres puntos fijos y el dominio', () => {
    expect(enmascarar('ana.prueba@example.com')).toBe('a•••@example.com');
    expect(enmascarar('maria.ejemplo@example.com')).toBe('m•••@example.com');
    expect(enmascarar('a@example.com')).toBe('•••@example.com');
  });

  it('escribe el código en el log con el correo enmascarado, nunca completo', async () => {
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    await enviadorRegistro('ana.prueba@example.com', 'activar', '123456');
    expect(log).toHaveBeenCalledWith('codigo-residente a•••@example.com activar 123456');
    expect(String(log.mock.calls[0][0])).not.toContain('ana.prueba');
    log.mockRestore();
  });
});

describe('enviadorPara (CODIGO_MODO)', () => {
  const base = { appEnv: 'development', puerto: 3000, databaseUrl: '', databaseUrlMigraciones: '', appOrigen: '', keyloopHoy: undefined, sesionInactividadHoras: 4, sesionVidaMaximaHoras: 14, confiarProxies: 0 } as const;

  it('con modo registro usa el registro', () => {
    expect(enviadorPara({ ...base, residentesHabilitado: true, codigoModo: 'registro' })).toBe(enviadorRegistro);
  });

  it('sin proveedor y con las rutas encendidas falla claro en lugar de caer en registro', () => {
    expect(() => enviadorPara({ ...base, appEnv: 'production', residentesHabilitado: true, codigoModo: null })).toThrow(/CODIGO_MODO/);
  });

  it('sin proveedor y con las rutas apagadas (producción) arranca, pero enviar falla', async () => {
    const enviar = enviadorPara({ ...base, appEnv: 'production', residentesHabilitado: false, codigoModo: null });
    await expect(enviar('a@example.com', 'activar', '123456')).rejects.toThrow(/proveedor/);
  });
});
