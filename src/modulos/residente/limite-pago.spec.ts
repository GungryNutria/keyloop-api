import { corteDelPeriodo } from '../../core/fechas-cobranza';
import { limitePago } from './limite-pago';

/** D = 15 y N = 10: el periodo de diciembre empieza el 15; la ventana de pago es del 16 al 25 y el corte, el 26. */
const reglas = (hoy: string, mesesGracia = 0) => ({ hoy, mesesGracia, diasAviso: 5, diaInicio: 15, diasParaPagar: 10 });
const tag = (pagadoHasta: string | null, reanudado: string | null = null) => ({ pagadoHasta, sinCobro: false, reanudado });

describe('limitePago (spec 020, D1)', () => {
  it('MOROSO dentro de sus días para pagar: el corte de la 017 (D 15 / N 10 → el 26, último día para pagar el 25)', () => {
    expect(limitePago(tag('2026-11'), reglas('2026-12-20'))).toBe('2026-12-26');
    expect(corteDelPeriodo('2026-12-20', 15, 10)).toBe('2026-12-26'); // la misma fecha que el helper de corte
    expect(limitePago(tag('2026-11'), reglas('2026-12-25'))).toBe('2026-12-26');
  });

  it('pasado el corte es SUSPENDER y no hay fecha; al corriente o sin pagos tampoco', () => {
    expect(limitePago(tag('2026-11'), reglas('2026-12-26'))).toBeNull();
    expect(limitePago(tag('2026-12'), reglas('2026-12-20'))).toBeNull();
    expect(limitePago(tag(null), reglas('2026-12-20'))).toBeNull();
    expect(limitePago({ ...tag('2026-11'), sinCobro: true }, reglas('2026-12-20'))).toBeNull();
  });

  it('con gracia el corte que manda es el del mes en que se acaba la gracia, no el del periodo en curso', () => {
    expect(limitePago(tag('2026-11'), reglas('2026-12-28', 1))).toBe('2027-01-26');
    expect(corteDelPeriodo('2026-12-28', 15, 10)).toBe('2026-12-26'); // ya pasó: no sirve como límite
  });

  it('reanudado (spec 019) pasado el corte: paga a más tardar al iniciar el periodo siguiente', () => {
    expect(limitePago(tag('2026-11', '2026-12'), reglas('2026-12-28'))).toBe('2027-01-15');
  });
});
