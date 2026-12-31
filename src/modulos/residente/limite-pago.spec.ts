import { corteDelPeriodo } from '../../core/fechas-cobranza';
import { sumarDias } from '../../core/meses';
import { limitePago, ultimoDiaPago } from './limite-pago';

/** D = 15 y N = 10: el periodo de diciembre empieza el 15; la ventana de pago es del 16 al 25 y el corte, el 26. */
const reglas = (hoy: string, mesesGracia = 0) => ({ hoy, mesesGracia, diasAviso: 5, diaInicio: 15, diasParaPagar: 10, calendario: null });
const tag = (pagadoHasta: string | null, reanudado: string | null = null) => ({ pagadoHasta, sinCobro: false, reanudado });

describe('ultimoDiaPago (spec 020, D1)', () => {
  it('limitePago (el `suspendeEl` de /inicio) sigue siendo el corte, primer día en SUSPENDER', () => {
    expect(limitePago(tag('2026-11'), reglas('2026-12-20'))).toBe('2026-12-26');
    expect(limitePago(tag('2026-11', '2026-12'), reglas('2026-12-28'))).toBe('2027-01-15');
  });

  it('MOROSO dentro de sus días para pagar: el último día inclusivo es el anterior al corte de la 017 (D 15 / N 10 → el 25)', () => {
    expect(ultimoDiaPago(tag('2026-11'), reglas('2026-12-20'))).toBe('2026-12-25');
    expect(corteDelPeriodo('2026-12-20', 15, 10, null)).toBe('2026-12-26'); // el corte, primer día en SUSPENDER
    expect(ultimoDiaPago(tag('2026-11'), reglas('2026-12-25'))).toBe('2026-12-25'); // el mismo 25 todavía es MOROSO
  });

  it('pasado el último día es SUSPENDER y no hay fecha; al corriente o sin pagos tampoco', () => {
    expect(ultimoDiaPago(tag('2026-11'), reglas('2026-12-26'))).toBeNull();
    expect(ultimoDiaPago(tag('2026-12'), reglas('2026-12-20'))).toBeNull();
    expect(ultimoDiaPago(tag(null), reglas('2026-12-20'))).toBeNull();
    expect(ultimoDiaPago({ ...tag('2026-11'), sinCobro: true }, reglas('2026-12-20'))).toBeNull();
  });

  it('con gracia manda el corte del mes en que se acaba la gracia, no el del periodo en curso', () => {
    expect(ultimoDiaPago(tag('2026-11'), reglas('2026-12-28', 1))).toBe('2027-01-25');
    expect(corteDelPeriodo('2026-12-28', 15, 10, null)).toBe('2026-12-26'); // ya pasó: no sirve como límite
  });

  it('reanudado (spec 019) pasado el corte: paga a más tardar el último día de su periodo', () => {
    expect(ultimoDiaPago(tag('2026-11', '2026-12'), reglas('2026-12-28'))).toBe('2027-01-14');
  });

  it('la fecha es inclusiva: ese día sigue en MOROSO y el siguiente ya no', () => {
    for (const [x, hoy, g] of [[tag('2026-11'), '2026-12-20', 0], [tag('2026-11'), '2026-12-28', 1], [tag('2026-11', '2026-12'), '2026-12-28', 0]] as const) {
      const ultimo = ultimoDiaPago(x, reglas(hoy, g)) as string;
      expect(ultimoDiaPago(x, reglas(ultimo, g))).toBe(ultimo);
      expect(ultimoDiaPago(x, reglas(sumarDias(ultimo, 1), g))).toBeNull();
    }
  });
});
