import { corteDelPeriodo } from '../core/fechas-cobranza';
import { horaEnZona, hoyEnZona } from './hoy';

/** Spec 017 (D-10): el corte se compara contra el "hoy" de la privada, no contra el del servidor (UTC en el contenedor). */
describe('hoyEnZona y el corte del periodo', () => {
  afterEach(() => jest.useRealTimers());

  it('a las 21:00 del 25-dic en Ciudad de México ya es 26 en UTC: la privada todavía no llega al corte (D = 15, N = 10)', () => {
    jest.useFakeTimers({ now: new Date('2026-12-26T03:00:00Z') });
    const hoyMx = hoyEnZona('America/Mexico_City');
    const hoyUtc = hoyEnZona('UTC');
    expect([hoyMx, hoyUtc]).toEqual(['2026-12-25', '2026-12-26']);
    expect(corteDelPeriodo(hoyMx, 15, 10, null)).toBe('2026-12-26');
    expect([hoyMx >= corteDelPeriodo(hoyMx, 15, 10, null), hoyUtc >= corteDelPeriodo(hoyUtc, 15, 10, null)]).toEqual([false, true]);
  });

  it('el cambio de periodo también sigue a la zona: a la 01:30 del 15-dic en CDMX ya corre el periodo de diciembre; en Tijuana aún es 14 (noviembre)', () => {
    jest.useFakeTimers({ now: new Date('2026-12-15T07:30:00Z') }); // 14-dic 23:30 en Tijuana, 15-dic 01:30 en CDMX
    expect([hoyEnZona('America/Tijuana'), hoyEnZona('America/Mexico_City')]).toEqual(['2026-12-14', '2026-12-15']);
    expect([corteDelPeriodo(hoyEnZona('America/Tijuana'), 15, 10, null), corteDelPeriodo(hoyEnZona('America/Mexico_City'), 15, 10, null)]).toEqual(['2026-11-26', '2026-12-26']);
  });

  it('KEYLOOP_HOY (fuera de producción) manda sobre el reloj', () => {
    jest.useFakeTimers({ now: new Date('2026-12-26T03:00:00Z') });
    expect(hoyEnZona('America/Mexico_City', '2027-02-20')).toBe('2027-02-20');
  });
});

describe('horaEnZona (spec 021)', () => {
  it('la hora local de la privada, de 0 a 23', () => {
    expect(horaEnZona('America/Monterrey', new Date('2026-12-30T15:00:00Z'))).toBe(9);
    expect(horaEnZona('America/Monterrey', new Date('2026-12-31T05:59:00Z'))).toBe(23);
    expect(horaEnZona('America/Monterrey', new Date('2026-12-31T06:00:00Z'))).toBe(0);
    expect(horaEnZona('America/Tijuana', new Date('2026-12-30T15:00:00Z'))).toBe(7);
  });
});

