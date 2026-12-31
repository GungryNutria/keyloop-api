import { DIA_MAXIMO_CORTE, diasParaPagarValidos, estadoCobranza } from './estado-cobranza';
import type { EstadoCobranza } from './tipos';
import { corteDelPeriodo, suspendeEl, venceEl } from './fechas-cobranza';
import { inicioPeriodo, periodoDe, sumarDias, sumarMeses, ultimoDiaDelMes } from './meses';

/**
 * Spec 017 (S-1; T-0 D-1, D-2, D-10): matriz de bordes de los días para pagar, validada a mano en la review del PR-A y
 * persistida aquí como unitarias (antes solo la cubría la e2e de CI). Recorre todos los pares válidos D = 1..28,
 * N = 0..28 − D (406), con cruce de fin de mes, de año y febrero (bisiesto o no).
 */
const PARES: [number, number][] = [];
for (let d = 1; d <= 28; d += 1) for (let n = 0; d + n <= DIA_MAXIMO_CORTE; n += 1) PARES.push([d, n]);

/** Pagado hasta nov-2026 (cruza de año), dic-2026 (corte en enero), ene-2027 (febrero no bisiesto), ene-2028 (bisiesto). */
const PAGADOS = ['2026-11', '2026-12', '2027-01', '2028-01'];

const estado = (pagadoHasta: string | null, hoy: string, mesesGracia: number, diaInicio: number, diasParaPagar: number): EstadoCobranza =>
  estadoCobranza({ pagadoHasta, sinCobro: false, hoy, mesesGracia, diasAviso: 7, diaInicio, diasParaPagar, calendario: null });

describe('spec 017, D-2: D + N ≤ 28 (diasParaPagarValidos, igual que el CHECK privadas_dias_para_pagar_ck)', () => {
  it('con D = 1..28 y N = 0..28 acepta exactamente D + N ≤ 28; N negativo nunca', () => {
    expect(PARES.length).toBe(406);
    for (let d = 1; d <= 28; d += 1) {
      for (let n = -1; n <= 28; n += 1) expect([d, n, diasParaPagarValidos(d, n)]).toEqual([d, n, n >= 0 && d + n <= 28]);
    }
  });

  it('los bordes: (1, 27), (18, 10), (28, 0) y (15, 13) sí; (1, 28), (18, 11), (28, 1), (15, 14) y (15, −1) no', () => {
    expect([[1, 27], [18, 10], [28, 0], [15, 13]].map(([d, n]) => diasParaPagarValidos(d, n))).toEqual([true, true, true, true]);
    expect([[1, 28], [18, 11], [28, 1], [15, 14], [15, -1]].map(([d, n]) => diasParaPagarValidos(d, n))).toEqual([false, false, false, false, false]);
  });
});

describe('spec 017, D-1: matriz de bordes del estado con N días para pagar (todos los pares válidos)', () => {
  it('N solo cambia SUSPENDER por MOROSO: OK, AVISAR y SIN_PAGO quedan igual que con N = 0 (AC-3 en toda la matriz)', () => {
    const fallas: string[] = [];
    let cambios = 0;
    for (const [d, n] of PARES) {
      for (const p of [...PAGADOS, null]) {
        for (const g of [0, 1]) {
          for (let i = 0; i < 50; i += 1) {
            const hoy = sumarDias('2026-12-01', i * 10 + (d % 7));
            const con = estado(p, hoy, g, d, n);
            const sin = estado(p, hoy, g, d, 0);
            if (con === sin) continue;
            cambios++;
            if (sin !== 'SUSPENDER' || con !== 'MOROSO') fallas.push(`${d}/${n} ${p} g${g} ${hoy}: ${sin}>${con}`);
          }
        }
      }
    }
    expect(fallas).toEqual([]);
    expect(cambios).toBeGreaterThan(0);
  });

  it('el primer día SUSPENDER es suspendeEl (día 1 del periodo + D + N) y de ahí no regresa; el día anterior sigue en la carga', () => {
    const fallas: string[] = [];
    for (const [d, n] of PARES) {
      for (const p of PAGADOS) {
        for (const g of [0, 1]) {
          const corte = suspendeEl(p, g, d, n, null);
          const caso = `${d}/${n} ${p} g${g} corte ${corte}`;
          // el corte cae en el mes p + g + 1, salvo D + N = 28 en un febrero de 28 días (1 de marzo)
          const mes = sumarMeses(p, g + 1);
          if (corte.slice(0, 7) !== (d + n === 28 && ultimoDiaDelMes(mes).endsWith('-28') ? sumarMeses(mes, 1) : mes)) fallas.push(`${caso}: mes`);
          const antes = estado(p, sumarDias(corte, -1), g, d, n);
          if (antes !== (g === 0 && n === 0 ? 'AVISAR' : 'MOROSO')) fallas.push(`${caso}: día anterior ${antes}`);
          for (const k of [0, 1, 2, 15, 31]) if (estado(p, sumarDias(corte, k), g, d, n) !== 'SUSPENDER') fallas.push(`${caso}: +${k}`);
        }
      }
    }
    expect(fallas).toEqual([]);
  });

  it('AVISAR y venceEl no dependen de N (D-4): el último día AVISAR es venceEl = día D del mes siguiente al pagado; el siguiente ya debe', () => {
    const fallas: string[] = [];
    for (const [d, n] of PARES) {
      for (const p of PAGADOS) {
        const vence = venceEl(p, d);
        if (vence !== inicioPeriodo(sumarMeses(p, 1), d)) fallas.push(`${d}/${n} ${p}: venceEl ${vence}`);
        if (estado(p, vence, 0, d, n) !== 'AVISAR') fallas.push(`${d}/${n} ${p}: ${vence} no es AVISAR`);
        // con gracia 0, al día siguiente del vencimiento: MOROSO si hay días para pagar, SUSPENDER si N = 0
        if (estado(p, sumarDias(vence, 1), 0, d, n) !== (n === 0 ? 'SUSPENDER' : 'MOROSO')) fallas.push(`${d}/${n} ${p}: día siguiente a ${vence}`);
      }
    }
    expect(fallas).toEqual([]);
  });

  it('AC-1 en los bordes del mes: D = 15, N = 10 corta el 26 (dic, ene y feb); D = 18, N = 10 corta el 1-mar-2027 y el 29-feb-2028', () => {
    expect([suspendeEl('2026-11', 0, 15, 10, null), suspendeEl('2026-12', 0, 15, 10, null), suspendeEl('2027-01', 0, 15, 10, null)]).toEqual(['2026-12-26', '2027-01-26', '2027-02-26']);
    expect([suspendeEl('2027-01', 0, 18, 10, null), suspendeEl('2028-01', 0, 18, 10, null), suspendeEl('2027-01', 0, 1, 27, null), suspendeEl('2027-01', 0, 28, 0, null)]).toEqual(['2027-03-01', '2028-02-29', '2027-03-01', '2027-03-01']);
  });
});

describe('spec 017, D-10: corteDelPeriodo', () => {
  it('D = 15, N = 10: el 26 del mes en que inició el periodo en curso (el día D ya es del periodo nuevo); antes del día D, el del mes anterior (cruce de año)', () => {
    expect(['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-25', '2026-12-26', '2027-01-14', '2027-01-15'].map((h) => corteDelPeriodo(h, 15, 10, null))).toEqual([
      '2026-11-26', '2026-12-26', '2026-12-26', '2026-12-26', '2026-12-26', '2026-12-26', '2027-01-26',
    ]);
    // discriminantes: sin días para pagar el corte es el D + 1; con D = 1 el periodo es el mes calendario
    expect([corteDelPeriodo('2026-12-20', 15, 0, null), corteDelPeriodo('2026-12-01', 1, 0, null), corteDelPeriodo('2026-12-31', 1, 27, null)]).toEqual(['2026-12-16', '2026-12-02', '2026-12-29']);
  });

  it('D + N = 28 en febrero: 1-mar-2027 (no bisiesto) y 29-feb-2028 (bisiesto)', () => {
    expect([corteDelPeriodo('2027-02-20', 18, 10, null), corteDelPeriodo('2028-02-20', 18, 10, null), corteDelPeriodo('2027-02-28', 28, 0, null)]).toEqual(['2027-03-01', '2028-02-29', '2027-03-01']);
  });

  it('en toda la matriz: es suspendeEl del periodo anterior con gracia 0, cae entre el inicio del periodo (exclusivo) y el día 1 + 28, y no depende del día dentro del periodo', () => {
    const fallas: string[] = [];
    for (const [d, n] of PARES) {
      for (let i = 0; i < 70; i += 1) {
        const hoy = sumarDias('2026-11-20', i * 7);
        const periodo = periodoDe(hoy, d);
        const corte = corteDelPeriodo(hoy, d, n, null);
        const caso = `${d}/${n} ${hoy} corte ${corte}`;
        if (corte !== suspendeEl(sumarMeses(periodo, -1), 0, d, n, null)) fallas.push(`${caso}: suspendeEl`);
        if (!(corte > inicioPeriodo(periodo, d) && corte <= sumarDias(`${periodo}-01`, 28))) fallas.push(`${caso}: fuera de rango`);
        if (corteDelPeriodo(inicioPeriodo(periodo, d), d, n, null) !== corte) fallas.push(`${caso}: cambia dentro del periodo`);
      }
    }
    expect(fallas).toEqual([]);
  });
});
