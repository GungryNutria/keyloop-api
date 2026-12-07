import { celularVisible, esTelefonoProvisional, exigeTelefono, normalizarCelular, normalizarCorreo, TELEFONO_PROVISIONAL } from './contacto';

describe('normalizarCorreo (P-OPC-8)', () => {
  it('recorta, pasa a minúsculas y acepta correos bien formados', () => {
    expect(normalizarCorreo('  Ana.Perez+caja@Demo.Test ')).toBe('ana.perez+caja@demo.test');
    expect(normalizarCorreo('a@b.co')).toBe('a@b.co');
    expect(normalizarCorreo('a@sub.dominio.com.mx')).toBe('a@sub.dominio.com.mx');
  });

  it.each([
    'sin-arroba', 'a@@b.co', 'a@b@c.co', '@demo.test', 'a@', 'a@demo', 'a@demo.', 'a@.demo.co', 'a@demo..co', 'a@demo.c', 'a@demo.c0m',
    'a b@demo.test', 'a@de mo.test', 'a..b@demo.test', '.a@demo.test', 'a.@demo.test', 'a@-demo.test', 'a@demo-.test', 'á@demo.test', '', '   ',
  ])('rechaza %j', (malo) => {
    expect(normalizarCorreo(malo)).toBeNull();
  });
});

describe('normalizarCelular', () => {
  it('acepta 10 dígitos con separadores y rechaza lo demás', () => {
    expect(normalizarCelular('871 000-0010')).toBe('8710000010');
    expect(normalizarCelular('(871) 000.0010')).toBe('8710000010');
    expect(normalizarCelular('871000001')).toBeNull();
    expect(normalizarCelular('87100000101')).toBeNull();
    expect(normalizarCelular('87100x0010')).toBeNull();
    expect(normalizarCelular('')).toBeNull();
    expect(normalizarCelular(null)).toBeNull();
  });
});

describe('teléfono provisional (003/REQ-10 a REQ-13)', () => {
  it('es 0000000000 y solo ese valor cuenta como provisional', () => {
    expect(TELEFONO_PROVISIONAL).toBe('0000000000');
    expect(esTelefonoProvisional('0000000000')).toBe(true);
    expect(esTelefonoProvisional('8710000001')).toBe(false);
    expect(esTelefonoProvisional(null)).toBe(false);
  });

  it('residente, proveedor y escolar exigen teléfono; visita y personal especial, no', () => {
    expect(['residente', 'proveedor', 'escolar'].map(exigeTelefono)).toEqual([true, true, true]);
    expect(['visita_programada', 'personal_especial'].map(exigeTelefono)).toEqual([false, false]);
  });

  it('celularVisible oculta el provisional y deja pasar lo demás', () => {
    expect(celularVisible('0000000000')).toBeNull();
    expect(celularVisible(null)).toBeNull();
    expect(celularVisible('8710000001')).toBe('8710000001');
  });
});
