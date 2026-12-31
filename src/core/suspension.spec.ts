import { atrasoAlCorte, coincideEstatusExcel, DIA_MAXIMO_CORTE, estadoCobranza, estadoParaTotales, suspension } from './estado-cobranza';
import { suspendeEl } from './fechas-cobranza';
import { sumarDias } from './meses';
import type { EstadoCobranza, Suspension } from './tipos';

/**
 * Spec 017 (S-2; T-0 D-3; decisión del Chief del 2026-12-17, P1 → A): etiqueta derivada de SUSPENDER. Suspendido en el
 * primer corte sin pagar, Moroso desde el segundo (atrasoAlCorte − gracia ≥ 2). Aquí se prueba la matriz de bordes
 * contra `suspendeEl`. Su contraparte SQL (`modulos/busqueda/suspension-sql.ts`, filtro `?estado` de la búsqueda) se
 * compara con esta regla en `test/suspension.e2e-spec.ts`, que solo corre en `integracion`.
 */
const PARES: [number, number][] = [];
for (let d = 1; d <= 28; d += 1) for (let n = 0; d + n <= DIA_MAXIMO_CORTE; n += 1) PARES.push([d, n]);
const PAGADOS = ['2026-11', '2026-12', '2027-01', '2028-01'];

const entrada = (pagadoHasta: string | null, hoy: string, mesesGracia: number, diaInicio: number, diasParaPagar: number, sinCobro = false) =>
  ({ pagadoHasta, sinCobro, hoy, mesesGracia, diasAviso: 7, diaInicio, diasParaPagar, calendario: null });
const etiqueta = (pagadoHasta: string | null, hoy: string, mesesGracia: number, diaInicio: number, diasParaPagar: number): Suspension | null =>
  suspension(entrada(pagadoHasta, hoy, mesesGracia, diaInicio, diasParaPagar));

describe('spec 017, D-3: suspension (SUSPENDIDO / MOROSO)', () => {
  it('AC del Chief: D = 15, N = 10, g = 0, pagado hasta 2026-11 (vence el 15-dic): Por pagar al 25-dic, SUSPENDIDO del 26-dic al 25-ene, MOROSO desde el 26-ene', () => {
    const dias = ['2026-12-15', '2026-12-16', '2026-12-25', '2026-12-26', '2027-01-15', '2027-01-25', '2027-01-26', '2027-02-26', '2027-12-31'];
    expect(dias.map((h) => [h, estadoCobranza(entrada('2026-11', h, 0, 15, 10)), etiqueta('2026-11', h, 0, 15, 10)])).toEqual([
      ['2026-12-15', 'AVISAR', null],
      ['2026-12-16', 'MOROSO', null],
      ['2026-12-25', 'MOROSO', null],
      ['2026-12-26', 'SUSPENDER', 'SUSPENDIDO'],
      ['2027-01-15', 'SUSPENDER', 'SUSPENDIDO'],
      ['2027-01-25', 'SUSPENDER', 'SUSPENDIDO'],
      ['2027-01-26', 'SUSPENDER', 'MOROSO'],
      ['2027-02-26', 'SUSPENDER', 'MOROSO'],
      ['2027-12-31', 'SUSPENDER', 'MOROSO'],
    ]);
  });

  it('la gracia corre la etiqueta junto con el corte: con g = 1 (D = 15, N = 10) SUSPENDIDO desde el 26-ene y MOROSO desde el 26-feb', () => {
    expect(['2027-01-25', '2027-01-26', '2027-02-25', '2027-02-26'].map((h) => etiqueta('2026-11', h, 1, 15, 10))).toEqual([null, 'SUSPENDIDO', 'SUSPENDIDO', 'MOROSO']);
  });

  it('nulo sin SUSPENDER: exento (OK) y nunca pagó (SIN_PAGO, también fuera de la carga)', () => {
    expect(suspension(entrada('2020-01', '2026-12-26', 0, 15, 10, true))).toBeNull();
    expect(estadoCobranza(entrada(null, '2026-12-26', 0, 15, 10))).toBe('SIN_PAGO');
    expect(etiqueta(null, '2026-12-26', 0, 15, 10)).toBeNull();
  });

  it('matriz de bordes (D = 1..28, N = 0..28 − D, g = 0..2): SUSPENDIDO desde suspendeEl(P, g) y MOROSO desde suspendeEl(P, g + 1), sin regresar', () => {
    const fallas: string[] = [];
    for (const [d, n] of PARES) {
      for (const p of PAGADOS) {
        for (const g of [0, 1, 2]) {
          const suspende = suspendeEl(p, g, d, n, null);
          const moroso = suspendeEl(p, g + 1, d, n, null);
          const caso = `${d}/${n} ${p} g${g}`;
          if (etiqueta(p, sumarDias(suspende, -1), g, d, n) !== null) fallas.push(`${caso}: antes de ${suspende}`);
          for (const k of [0, 1, 15]) if (etiqueta(p, sumarDias(suspende, k), g, d, n) !== 'SUSPENDIDO') fallas.push(`${caso}: ${suspende} +${k}`);
          if (etiqueta(p, sumarDias(moroso, -1), g, d, n) !== 'SUSPENDIDO') fallas.push(`${caso}: día anterior a ${moroso}`);
          for (const k of [0, 1, 15, 31, 400]) if (etiqueta(p, sumarDias(moroso, k), g, d, n) !== 'MOROSO') fallas.push(`${caso}: ${moroso} +${k}`);
        }
      }
    }
    expect(fallas).toEqual([]);
  });

  it('en toda la matriz y fechas corridas: hay etiqueta si y solo si es SUSPENDER, y es MOROSO si y solo si atrasoAlCorte − g ≥ 2', () => {
    const fallas: string[] = [];
    let morosos = 0;
    for (const [d, n] of PARES) {
      for (const p of [...PAGADOS, null]) {
        for (const g of [0, 1]) {
          for (let i = 0; i < 30; i += 1) {
            const hoy = sumarDias('2026-12-01', i * 17 + (d % 5));
            const e = entrada(p, hoy, g, d, n);
            const est = estadoCobranza(e);
            const s = suspension(e);
            const esperado = est !== 'SUSPENDER' ? null : atrasoAlCorte({ hoy, diaInicio: d, diasParaPagar: n, calendario: null, pagadoHasta: p as string }) - g >= 2 ? 'MOROSO' : 'SUSPENDIDO';
            if (s !== esperado) fallas.push(`${d}/${n} ${p} g${g} ${hoy}: ${est} ${s}`);
            if (s === 'MOROSO') morosos++;
          }
        }
      }
    }
    expect(fallas).toEqual([]);
    expect(morosos).toBeGreaterThan(0);
  });
});

describe('spec 017: coincideEstatusExcel (diferencias de la importación, REQ-101; Moroso = cualquier corte)', () => {
  const casos: [string, EstadoCobranza, Suspension | null, boolean][] = [
    ['OK', 'OK', null, true],
    ['OK', 'AVISAR', null, false],
    ['AVISAR', 'AVISAR', null, true],
    ['MOROSO', 'MOROSO', null, true], // Por pagar (ventana D + 1 .. D + N)
    ['MOROSO', 'SUSPENDER', 'MOROSO', true], // 2 cortes o más
    ['MOROSO', 'SUSPENDER', 'SUSPENDIDO', true], // 1er corte: también Moroso (decisión del Chief, 2026-12-18)
    ['MOROSO', 'OK', null, false],
    ['MOROSO', 'AVISAR', null, false],
    ['MOROSO', 'SIN_PAGO', null, false],
    ['SUSPENDER', 'SUSPENDER', 'SUSPENDIDO', true],
    ['SUSPENDER', 'SUSPENDER', 'MOROSO', true], // igual que antes del cambio: no aparecen diferencias nuevas
    ['SUSPENDER', 'MOROSO', null, false],
    ['SUSPENDER', 'SIN_PAGO', null, false],
  ];
  it.each(casos)('Excel %s contra Keyloop %s/%s → %s', (estatus, estado, s, coincide) => {
    expect(coincideEstatusExcel(estatus, estado, s)).toBe(coincide);
  });
});

describe('spec 017, D-3: estadoParaTotales (totales de diferenciasEstatus coherentes con porTag)', () => {
  const casos: [string | null, EstadoCobranza, Suspension | null, string][] = [
    ['MOROSO', 'SUSPENDER', 'MOROSO', 'MOROSO'], // coincide: cuenta en la columna del Excel
    ['MOROSO', 'MOROSO', null, 'MOROSO'],
    ['MOROSO', 'SUSPENDER', 'SUSPENDIDO', 'MOROSO'], // 1er corte: también coincide
    ['MOROSO', 'AVISAR', null, 'AVISAR'], // diferencia: su estado
    ['SUSPENDER', 'SUSPENDER', 'MOROSO', 'SUSPENDER'],
    ['OK', 'AVISAR', null, 'AVISAR'],
    ['SACAR', 'OK', null, 'OK'], // no comparable
    [null, 'SIN_PAGO', null, 'SIN_PAGO'],
  ];
  it.each(casos)('Excel %s, Keyloop %s/%s → %s', (estatus, estado, s, columna) => {
    expect(estadoParaTotales(estatus, estado, s)).toBe(columna);
  });

  it('sin diferencias por TAG, los totales de Keyloop de las columnas comparables son los del Excel', () => {
    const tags: [string, EstadoCobranza, Suspension | null][] = [['MOROSO', 'SUSPENDER', 'MOROSO'], ['MOROSO', 'SUSPENDER', 'SUSPENDIDO'], ['MOROSO', 'MOROSO', null], ['SUSPENDER', 'SUSPENDER', 'SUSPENDIDO'], ['OK', 'OK', null]];
    expect(tags.every(([x, e, s]) => coincideEstatusExcel(x, e, s))).toBe(true);
    const contar = (xs: string[]) => xs.reduce<Record<string, number>>((a, x) => ({ ...a, [x]: (a[x] ?? 0) + 1 }), {});
    expect(contar(tags.map(([x, e, s]) => estadoParaTotales(x, e, s)))).toEqual(contar(tags.map(([x]) => x)));
  });
});
