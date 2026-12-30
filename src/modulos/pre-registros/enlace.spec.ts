import { codigoDe, huellaDelCodigo } from './enlace';

describe('código del pre-registro (spec 051)', () => {
  it('AC-13: sale siempre el mismo del mismo token, son 6 dígitos y conserva los ceros a la izquierda', () => {
    const codigos = Array.from({ length: 300 }, (_, i) => codigoDe(`token-ficticio-${i}`, 0));
    expect(codigos.every((c) => /^\d{6}$/.test(c))).toBe(true);
    expect(codigos.some((c) => c.startsWith('0'))).toBe(true);
    expect(codigos).toEqual(Array.from({ length: 300 }, (_, i) => codigoDe(`token-ficticio-${i}`, 0)));
    expect(new Set(Array.from({ length: 10 }, (_, n) => codigoDe('token-ficticio', n))).size).toBe(10);
  });

  it('la fórmula no cambia: con otra, los códigos ya entregados dejarían de verse iguales', () => {
    expect([codigoDe('token-ficticio', 0), codigoDe('token-ficticio', 1)]).toEqual(['366541', '735990']);
  });

  it('la huella depende de la privada', () => {
    expect(huellaDelCodigo('a', '000123')).toMatch(/^[0-9a-f]{64}$/);
    expect(huellaDelCodigo('a', '000123')).not.toBe(huellaDelCodigo('b', '000123'));
  });
});
