import { DataSource } from 'typeorm';
import { estadoCobranza } from '../src/core/estado-cobranza';
import { dsApp } from './arnes';

describe('función SQL estado_cobranza equivale al núcleo', () => {
  let ds: DataSource;
  beforeAll(async () => {
    ds = dsApp();
    await ds.initialize();
  });
  afterAll(() => ds.destroy());

  it('coincide en una malla de pagados hasta, fechas, gracia y aviso', async () => {
    const filas: { pagado: string | null; sin: boolean; hoy: string; gracia: number; aviso: number; sql: string }[] = await ds.query(`
      SELECT to_char(p, 'YYYY-MM-DD') AS pagado, s AS sin, to_char(h::date, 'YYYY-MM-DD') AS hoy, g AS gracia, a AS aviso,
             estado_cobranza(p, s, h::date, g, a) AS sql
      FROM (SELECT generate_series(date '2026-01-01', date '2028-03-01', interval '1 month')::date AS p
            UNION ALL SELECT NULL) pagados,
           (VALUES (false), (true)) sins(s),
           generate_series(date '2026-02-25', date '2028-04-05', interval '9 days') h,
           (VALUES (0), (1), (2)) gs(g),
           (VALUES (0), (7), (31)) avs(a)`);
    expect(filas.length).toBeGreaterThan(20000);
    const distintos = filas.filter((f) => f.sql !== estadoCobranza({ pagadoHasta: f.pagado, sinCobro: f.sin, hoy: f.hoy, mesesGracia: f.gracia, diasAviso: f.aviso }));
    expect(distintos).toEqual([]);
    expect(new Set(filas.map((f) => f.sql))).toEqual(new Set(['OK', 'AVISAR', 'MOROSO', 'SUSPENDER', 'SIN_PAGO']));
  });

  it('los casos de AC-47 en SQL', async () => {
    const e = async (p: string | null, hoy = '2026-12-05') => (await ds.query('SELECT estado_cobranza($1, false, $2, 1, 7) AS e', [p, hoy]))[0].e;
    expect(await e('2026-12-01')).toBe('AVISAR');
    expect(await e('2026-11-01')).toBe('MOROSO');
    expect(await e('2026-09-01')).toBe('SUSPENDER');
    expect(await e('2026-07-01')).toBe('SUSPENDER');
    expect(await e(null)).toBe('SIN_PAGO');
    expect(await e('2026-12-01', '2026-11-20')).toBe('OK');
  });
});
