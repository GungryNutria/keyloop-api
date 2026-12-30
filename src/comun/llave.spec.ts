import { randomBytes } from 'node:crypto';
import { bearerValido } from './llave';
import { sha256 } from './sha256';

describe('llave de la frase del día (spec 056, E5)', () => {
  const vieja = randomBytes(32).toString('hex');
  const nueva = randomBytes(32).toString('base64url');
  const hashes = [sha256(vieja), sha256(nueva)];

  it('acepta cualquiera de las dos llaves configuradas', () => {
    expect([vieja, nueva].map((x) => bearerValido(`Bearer ${x}`, hashes))).toEqual([true, true]);
  });

  it('rechaza otra llave, el hash como llave, otros esquemas y formatos, y sin cabecera; sin hashes no entra nadie', () => {
    const malas = [`Bearer ${randomBytes(32).toString('hex')}`, `Bearer ${hashes[0]}`, `Basic ${vieja}`, vieja, `Bearer ${vieja} `, `Bearer  ${vieja}`, `Bearer ${vieja}\n`, `Bearer ${vieja.toUpperCase()}`, 'Bearer', 'Bearer ', '', undefined];
    for (const x of malas) expect([x, bearerValido(x, hashes)]).toEqual([x, false]);
    expect([bearerValido(`Bearer ${vieja}`, []), bearerValido(`Bearer ${vieja}`, ['abc']), bearerValido(undefined, [sha256('')]), bearerValido('Bearer corta', [sha256('corta')])]).toEqual([false, false, false, false]);
  });
});
