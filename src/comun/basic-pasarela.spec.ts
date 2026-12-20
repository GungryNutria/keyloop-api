import { createHash } from 'node:crypto';
import { basicValido } from './basic-pasarela';

const sha = (x: string) => createHash('sha256').update(x).digest('hex');
const basic = (u: string, c: string) => `Basic ${Buffer.from(`${u}:${c}`).toString('base64')}`;

describe('Basic del webhook de Openpay (spec 020 F2, T-3, S8)', () => {
  const USUARIO = 'openpay-webhook';
  const CLAVES = [sha('clave-vieja-123'), sha('clave-nueva-456')];

  it('acepta el usuario con cualquiera de las dos claves configuradas (rotación)', () => {
    expect(basicValido(basic(USUARIO, 'clave-vieja-123'), USUARIO, CLAVES)).toBe(true);
    expect(basicValido(basic(USUARIO, 'clave-nueva-456'), USUARIO, CLAVES)).toBe(true);
    expect(basicValido(basic(USUARIO, 'clave:con:dos-puntos'), USUARIO, [sha('clave:con:dos-puntos')])).toBe(true);
  });

  it('rechaza usuario o clave incorrectos, la clave en claro como hash, sin cabecera y formatos raros', () => {
    for (const cabecera of [
      basic(USUARIO, 'otra'), basic('otro-usuario', 'clave-vieja-123'), basic(USUARIO, ''), basic('', 'clave-vieja-123'), basic(USUARIO, CLAVES[0]),
      `Bearer ${Buffer.from(`${USUARIO}:clave-vieja-123`).toString('base64')}`, `Basic ${Buffer.from(`${USUARIO}clave-vieja-123`).toString('base64')}`,
      'Basic', 'Basic !!!', '', undefined,
    ]) expect([cabecera, basicValido(cabecera, USUARIO, CLAVES)]).toEqual([cabecera, false]);
  });

  it('sin hashes configurados o con un hash mal formado no entra nadie (y no truena)', () => {
    expect(basicValido(basic(USUARIO, 'clave-vieja-123'), USUARIO, [])).toBe(false);
    expect(basicValido(basic(USUARIO, 'clave-vieja-123'), USUARIO, ['abc'])).toBe(false);
  });
});
