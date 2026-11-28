import { normalizarCelular, normalizarCorreo } from './contacto';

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
