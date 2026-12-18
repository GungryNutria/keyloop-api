import { DataSource } from 'typeorm';
import { reanudadoVigente, suspendidoVigente } from '../src/core/suspendido';
import { dsApp } from './arnes';

/**
 * Spec 019: la función SQL `suspendido_vigente(desde, hoy, dia)` (migración 1797275900000) equivale a
 * `core/suspendido#suspendidoVigente` en la malla desde (y nulo) × hoy cada 3 días × día de inicio 1, 2, 15 y 28.
 */
describe('función SQL suspendido_vigente equivale al núcleo (spec 019)', () => {
  let ds: DataSource;
  beforeAll(async () => {
    ds = dsApp();
    await ds.initialize();
  });
  afterAll(() => ds.destroy());

  it('misma respuesta en toda la malla; el día de inicio cambia el resultado', async () => {
    const filas: { desde: string | null; hoy: string; dia: number; sql: boolean; sql1: boolean }[] = await ds.query(`
      SELECT to_char(s, 'YYYY-MM-DD') AS desde, to_char(h::date, 'YYYY-MM-DD') AS hoy, d AS dia,
             suspendido_vigente(s, h::date, d) AS sql, suspendido_vigente(s, h::date, 1) AS sql1
      FROM (SELECT generate_series(date '2026-10-01', date '2027-03-01', interval '1 month')::date AS s UNION ALL SELECT NULL) desdes,
           generate_series(date '2026-09-20', date '2027-04-10', interval '3 days') h,
           (VALUES (1), (2), (15), (28)) ds(d)`);
    expect(filas.length).toBeGreaterThan(1500);
    expect(filas.filter((f) => f.sql !== suspendidoVigente(f.desde, f.hoy, f.dia))).toEqual([]);
    expect(new Set(filas.map((f) => f.sql))).toEqual(new Set([true, false]));
    // discriminante: con día 15 hay fechas en que aún corre el periodo anterior
    expect(filas.filter((f) => f.dia === 15 && f.sql !== f.sql1).length).toBeGreaterThan(0);
  });

  it('reanudado_vigente = reanudadoVigente en la malla reanudado (y nulo) × pagado (y nulo) × hoy × día de inicio', async () => {
    const filas: { r: string | null; p: string | null; hoy: string; dia: number; sql: boolean }[] = await ds.query(`
      SELECT to_char(r, 'YYYY-MM-DD') AS r, to_char(p, 'YYYY-MM-DD') AS p, to_char(h::date, 'YYYY-MM-DD') AS hoy, d AS dia,
             reanudado_vigente(r, p, h::date, d) AS sql
      FROM (SELECT generate_series(date '2026-11-01', date '2027-02-01', interval '1 month')::date AS r UNION ALL SELECT NULL) rs,
           (SELECT generate_series(date '2026-09-01', date '2027-02-01', interval '1 month')::date AS p UNION ALL SELECT NULL) ps,
           generate_series(date '2026-10-25', date '2027-03-10', interval '4 days') h,
           (VALUES (1), (15), (28)) ds(d)`);
    expect(filas.length).toBeGreaterThan(10000);
    expect(filas.filter((f) => f.sql !== reanudadoVigente(f.r, f.p, f.hoy, f.dia))).toEqual([]);
    expect(filas.filter((f) => f.sql).length).toBeGreaterThan(0);
  });
});
