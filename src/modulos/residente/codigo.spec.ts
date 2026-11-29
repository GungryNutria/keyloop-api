import { Logger } from '@nestjs/common';
import { enmascarar, enviadorRegistro } from './codigo';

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
