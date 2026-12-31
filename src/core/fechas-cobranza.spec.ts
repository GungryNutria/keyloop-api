import { estadoCobranza } from './estado-cobranza';
import { suspendeEl, venceEl } from './fechas-cobranza';
import { finPeriodo, rangoMeses, sumarDias } from './meses';

describe('fechas de cobranza para el residente (REQ-R25, AC-R8)', () => {
  // spec 007 (D-7/D-8): con día 1 vence el día 1 del mes siguiente, inclusive (antes, el último día del mes pagado)
  it('vence el día 1 del mes siguiente al pagado (día de inicio 1)', () => {
    expect(venceEl('2026-12', 1)).toBe('2027-01-01');
    expect(venceEl('2026-12-01', 1)).toBe('2027-01-01');
    expect(venceEl('2027-02', 1)).toBe('2027-03-01');
    expect(venceEl('2028-02', 1)).toBe('2028-03-01');
  });

  // spec 007 (D-7/D-8): un día después que antes (antes, el día 1)
  it('se suspende el día 2 del mes pagado + gracia + 1 (día de inicio 1)', () => {
    expect(suspendeEl('2026-11', 1, 1, 0, null)).toBe('2027-01-02'); // 10000001 con 1 mes de gracia
    expect(suspendeEl('2026-11-01', 1, 1, 0, null)).toBe('2027-01-02');
    expect(suspendeEl('2026-11', 0, 1, 0, null)).toBe('2026-12-02');
    expect(suspendeEl('2026-11', 3, 1, 0, null)).toBe('2027-03-02');
    expect(suspendeEl('2026-12', 1, 1, 0, null)).toBe('2027-02-02');
  });

  // D-7/D-8: el día D del mes siguiente aún está al corriente (el texto original de AC-4 decía 2027-01-14 / 2027-02-15 / 2027-03-27).
  it('spec 007, AC-4: anclados al día de inicio del periodo', () => {
    expect(venceEl('2026-12', 15)).toBe('2027-01-15');
    expect(suspendeEl('2026-12', 1, 15, 0, null)).toBe('2027-02-16'); // el camino viejo daría 2027-02-01
    expect(venceEl('2027-02', 28)).toBe('2027-03-28');
    expect(venceEl('2026-12-01', 2)).toBe('2027-01-02');
    expect(suspendeEl('2026-11', 0, 28, 0, null)).toBe('2026-12-29');
  });

  it('venceEl es el fin del periodo pagado (D-8)', () => {
    for (const dia of [1, 2, 15, 28]) for (const m of rangoMeses('2027-11', 5)) expect(venceEl(m, dia)).toBe(finPeriodo(m, dia));
  });

  it('coincide con estadoCobranza: el día anterior es MOROSO y el día de la fecha ya es SUSPENDER, con cualquier día de inicio', () => {
    for (const dia of [1, 2, 15, 28]) {
      for (const gracia of [0, 1, 2, 3]) {
        for (const pagado of ['2026-01', '2026-11', '2026-12', '2027-01']) {
          const fecha = suspendeEl(pagado, gracia, dia, 0, null);
          const e = (hoy: string) => estadoCobranza({ pagadoHasta: pagado, sinCobro: false, hoy, mesesGracia: gracia, diasAviso: 7, diaInicio: dia, diasParaPagar: 0, calendario: null });
          expect([dia, gracia, pagado, e(fecha)]).toEqual([dia, gracia, pagado, 'SUSPENDER']);
          expect([dia, gracia, pagado, e(sumarDias(fecha, -1))]).toEqual([dia, gracia, pagado, gracia === 0 ? 'AVISAR' : 'MOROSO']);
          // el último día del periodo pagado aún no vence; el siguiente ya cuenta como atraso
          expect(e(venceEl(pagado, dia))).toBe('AVISAR');
          expect(e(sumarDias(venceEl(pagado, dia), 1))).toBe(gracia === 0 ? 'SUSPENDER' : 'MOROSO');
        }
      }
    }
  });

  it('spec 017 (D-1): con N días para pagar se suspende el día D + N + 1 del periodo siguiente al de gracia; venceEl no cambia', () => {
    expect(suspendeEl('2026-11', 0, 15, 10, null)).toBe('2026-12-26');
    expect(suspendeEl('2026-12', 0, 15, 10, null)).toBe('2027-01-26');
    expect(suspendeEl('2027-01', 0, 18, 10, null)).toBe('2027-03-01');
    expect(suspendeEl('2026-10', 1, 15, 10, null)).toBe('2026-12-26');
    expect(suspendeEl('2026-11', 0, 15, 0, null)).toBe('2026-12-16'); // discriminante: sin días para pagar
    expect(venceEl('2026-11', 15)).toBe('2026-12-15');
  });

  it('spec 017: suspendeEl con N coincide con estadoCobranza (el día anterior aún no suspende)', () => {
    for (const [dia, dias] of [[1, 0], [1, 27], [15, 10], [18, 10], [28, 0]]) {
      for (const gracia of [0, 1, 2]) {
        for (const pagado of ['2026-01', '2026-11', '2026-12', '2027-01']) {
          const fecha = suspendeEl(pagado, gracia, dia, dias, null);
          const e = (hoy: string) => estadoCobranza({ pagadoHasta: pagado, sinCobro: false, hoy, mesesGracia: gracia, diasAviso: 7, diaInicio: dia, diasParaPagar: dias, calendario: null });
          expect([dia, dias, gracia, pagado, e(fecha)]).toEqual([dia, dias, gracia, pagado, 'SUSPENDER']);
          expect([dia, dias, gracia, pagado, e(sumarDias(fecha, -1))]).toEqual([dia, dias, gracia, pagado, gracia === 0 && dias === 0 ? 'AVISAR' : 'MOROSO']);
        }
      }
    }
  });
});
