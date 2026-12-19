import { QueryFailedError } from 'typeorm';
import { esTransitorio } from './errores';

const pg = (code: string, message = 'x') => Object.assign(new Error(message), { code });

describe('esTransitorio (spec 022, N1)', () => {
  it('serialización, deadlock y conexión (también envueltos por TypeORM) son transitorios', () => {
    for (const c of ['40001', '40P01', '08006', '08003', '57P01', 'ECONNRESET']) expect([c, esTransitorio(pg(c))]).toEqual([c, true]);
    expect(esTransitorio(new QueryFailedError('SELECT 1', [], pg('40001')))).toBe(true);
    expect(esTransitorio(new Error('Connection terminated unexpectedly'))).toBe(true);
  });
  it('lo demás no: CHECK, llave, error de programación o un valor que no es Error', () => {
    for (const c of ['23514', '23505', '22P02', '42P01', '40000']) expect([c, esTransitorio(pg(c))]).toEqual([c, false]);
    expect(esTransitorio(new TypeError('x is undefined'))).toBe(false);
    expect(esTransitorio(null)).toBe(false);
    expect(esTransitorio('40001')).toBe(false);
  });
});
