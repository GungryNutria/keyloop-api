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
  const core = (f: Fila, diaInicio: number) => estadoCobranza({ pagadoHasta: f.pagado, sinCobro: f.sin, hoy: f.hoy, mesesGracia: f.gracia, diasAviso: f.aviso, diaInicio });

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
