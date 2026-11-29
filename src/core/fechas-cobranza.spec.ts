import { estadoCobranza } from './estado-cobranza';
import { suspendeEl, venceEl } from './fechas-cobranza';

describe('fechas de cobranza para el residente (REQ-R25, AC-R8)', () => {
  it('vence el último día del mes pagado', () => {
    expect(venceEl('2026-12')).toBe('2026-12-31');
    expect(venceEl('2026-12-01')).toBe('2026-12-31');
    expect(venceEl('2027-02')).toBe('2027-02-28');
    expect(venceEl('2028-02')).toBe('2028-02-29');
  });

  it('se suspende el día 1 del mes pagado + gracia + 1', () => {
    expect(suspendeEl('2026-11', 1)).toBe('2027-01-01'); // 10000001 con 1 mes de gracia
    expect(suspendeEl('2026-11-01', 1)).toBe('2027-01-01');
    expect(suspendeEl('2026-11', 0)).toBe('2026-12-01');
    expect(suspendeEl('2026-11', 3)).toBe('2027-03-01');
    expect(suspendeEl('2026-12', 1)).toBe('2027-02-01');
  });

  it('coincide con estadoCobranza: el día anterior es MOROSO y el día de la fecha ya es SUSPENDER', () => {
    for (const gracia of [0, 1, 2, 3]) {
      for (const pagado of ['2026-01', '2026-11', '2026-12']) {
        const dia = suspendeEl(pagado, gracia);
        const antes = new Date(Date.parse(`${dia}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
        const e = (hoy: string) => estadoCobranza({ pagadoHasta: pagado, sinCobro: false, hoy, mesesGracia: gracia, diasAviso: 7 });
        expect(e(dia)).toBe('SUSPENDER');
        expect(e(antes)).toBe(gracia === 0 ? 'AVISAR' : 'MOROSO');
        if (gracia > 0) expect(e(venceEl(pagado))).not.toBe('SUSPENDER');
      }
    }
  });
});
