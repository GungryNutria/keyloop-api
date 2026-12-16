import { DataSource } from 'typeorm';
import { estadoCobranza } from '../src/core/estado-cobranza';
import { dsApp } from './arnes';

/** Pagados hasta (y nulo) × sin cobro × hoy cada 9 días × gracia × aviso: más de 20 000 combinaciones. */
const MALLA = `
  FROM (SELECT generate_series(date '2026-01-01', date '2028-03-01', interval '1 month')::date AS p
        UNION ALL SELECT NULL) pagados,
       (VALUES (false), (true)) sins(s),
       generate_series(date '2026-02-25', date '2028-04-05', interval '9 days') h,
       (VALUES (0), (1), (2)) gs(g),
       (VALUES (0), (7), (31)) avs(a)`;

describe('función SQL estado_cobranza equivale al núcleo', () => {
  let ds: DataSource;
  beforeAll(async () => {
    ds = dsApp();
    await ds.initialize();
  });
  afterAll(() => ds.destroy());

  type Fila = { pagado: string | null; sin: boolean; hoy: string; gracia: number; aviso: number };
  const core = (f: Fila, diaInicio: number, diasParaPagar = 0) =>
    estadoCobranza({ pagadoHasta: f.pagado, sinCobro: f.sin, hoy: f.hoy, mesesGracia: f.gracia, diasAviso: f.aviso, diaInicio, diasParaPagar });

  it('AC-1 (spec 007, D-7): la sobrecarga de 6 con día 1 = la de 5 evaluada en hoy − 1, y el núcleo con día 1 coincide', async () => {
    const filas: (Fila & { sql5: string; sql5ayer: string; sql6: string })[] = await ds.query(`
      SELECT to_char(p, 'YYYY-MM-DD') AS pagado, s AS sin, to_char(h::date, 'YYYY-MM-DD') AS hoy, g AS gracia, a AS aviso,
             estado_cobranza(p, s, h::date, g, a) AS sql5, estado_cobranza(p, s, h::date - 1, g, a) AS sql5ayer,
             estado_cobranza(p, s, h::date, g, a, 1) AS sql6 ${MALLA}`);
    expect(filas.length).toBeGreaterThan(20000);
    expect(filas.filter((f) => f.sql6 !== f.sql5ayer)).toEqual([]);
    expect(filas.filter((f) => f.sql6 !== core(f, 1))).toEqual([]);
    // discriminante: con día 1 la regla sí cambia respecto a la de 5 argumentos (el día 1 del mes siguiente aún cubre)
    expect(filas.filter((f) => f.sql6 !== f.sql5).length).toBeGreaterThan(0);
    expect(new Set(filas.map((f) => f.sql6))).toEqual(new Set(['OK', 'AVISAR', 'MOROSO', 'SUSPENDER', 'SIN_PAGO']));
  });

  it('AC-2 (spec 007): con días 1, 2, 15 y 28, el núcleo = la sobrecarga de 6 argumentos; el día cambia el resultado', async () => {
    const filas: (Fila & { dia: number; sql: string; sql1: string })[] = await ds.query(`
      SELECT to_char(p, 'YYYY-MM-DD') AS pagado, s AS sin, to_char(h::date, 'YYYY-MM-DD') AS hoy, g AS gracia, a AS aviso, d AS dia,
             estado_cobranza(p, s, h::date, g, a, d) AS sql, estado_cobranza(p, s, h::date, g, a, 1) AS sql1
      ${MALLA}, (VALUES (1), (2), (15), (28)) ds(d)`);
    expect(filas.length).toBeGreaterThan(80000);
    expect(filas.filter((f) => f.sql !== core(f, f.dia))).toEqual([]);
    // discriminante: si el día se ignorara, día 15 daría lo mismo que día 1
    expect(filas.filter((f) => f.dia === 15 && f.sql !== f.sql1).length).toBeGreaterThan(0);
  });

  it('spec 017 (AC-1, AC-3, AC-3b): con (D, N) en (1,0), (15,0), (15,10), (1,27), (18,10) y (28,0), el núcleo = la sobrecarga de 7; N = 0 = la de 6', async () => {
    const filas: (Fila & { dia: number; dias: number; sql7: string; sql6: string; sql7n0: string })[] = await ds.query(`
      SELECT to_char(p, 'YYYY-MM-DD') AS pagado, s AS sin, to_char(h::date, 'YYYY-MM-DD') AS hoy, g AS gracia, a AS aviso, d AS dia, n AS dias,
             estado_cobranza(p, s, h::date, g, a, d, n) AS sql7, estado_cobranza(p, s, h::date, g, a, d) AS sql6,
             estado_cobranza(p, s, h::date, g, a, d, 0) AS sql7n0
      ${MALLA}, (VALUES (1, 0), (15, 0), (15, 10), (1, 27), (18, 10), (28, 0)) dn(d, n)`);
    expect(filas.length).toBeGreaterThan(120000);
    expect(filas.filter((f) => f.sql7 !== core(f, f.dia, f.dias))).toEqual([]);
    // AC-3: con N = 0 la de 7 es la de 6 (y por lo tanto las suites de la spec 007 no cambian)
    expect(filas.filter((f) => f.sql7n0 !== f.sql6)).toEqual([]);
    expect(filas.filter((f) => f.dias === 0 && f.sql7 !== f.sql6)).toEqual([]);
    // discriminante: si N se ignorara, (15, 10) daría lo mismo que (15, 0); y solo cambia SUSPENDER por MOROSO
    const distintas = filas.filter((f) => f.dia === 15 && f.dias === 10 && f.sql7 !== f.sql6);
    expect(distintas.length).toBeGreaterThan(0);
    expect(new Set(distintas.map((f) => `${f.sql6}>${f.sql7}`))).toEqual(new Set(['SUSPENDER>MOROSO']));
  });

  it('spec 017 (AC-1): D = 15, N = 10, gracia 0 en SQL: AVISAR el 15-dic, MOROSO del 16 al 25, SUSPENDER el 26; fin de año y febrero', async () => {
    const e = async (p: string, hoy: string) => (await ds.query('SELECT estado_cobranza($1, false, $2, 0, 7, 15, 10) AS e', [p, hoy]))[0].e;
    const casos: [string, string, string][] = [
      ['2026-11-01', '2026-12-15', 'AVISAR'], ['2026-11-01', '2026-12-16', 'MOROSO'], ['2026-11-01', '2026-12-25', 'MOROSO'], ['2026-11-01', '2026-12-26', 'SUSPENDER'],
      ['2026-12-01', '2027-01-15', 'AVISAR'], ['2026-12-01', '2027-01-25', 'MOROSO'], ['2026-12-01', '2027-01-26', 'SUSPENDER'],
      ['2027-01-01', '2027-02-25', 'MOROSO'], ['2027-01-01', '2027-02-26', 'SUSPENDER'],
    ];
    for (const [p, hoy, esperado] of casos) expect([p, hoy, await e(p, hoy)]).toEqual([p, hoy, esperado]);
    for (const [p, hoy] of casos) {
      const core17 = estadoCobranza({ pagadoHasta: p, sinCobro: false, hoy, mesesGracia: 0, diasAviso: 7, diaInicio: 15, diasParaPagar: 10 });
      expect([p, hoy, core17]).toEqual([p, hoy, await e(p, hoy)]);
    }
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
