import { HOY } from '../../test/f1-core';
import { desfaseVencimiento, entraEnCarga, estadoCobranza } from './estado-cobranza';
import { periodoDe, rangoMeses, sumarDias } from './meses';

const e = (pagadoHasta: string | null, hoy = HOY, sinCobro = false) =>
  estadoCobranza({ pagadoHasta, sinCobro, hoy, mesesGracia: 1, diasAviso: 7, diaInicio: 1 });

describe('estado de cobranza', () => {
  it('AC-47: F1 al 2026-12-05 con gracia 1 y N = 7', () => {
    expect(e('2026-12')).toBe('AVISAR'); // 10000003
    expect(e('2026-11')).toBe('MOROSO'); // 10000001 y 10000010
    expect(e('2026-09')).toBe('SUSPENDER'); // 10000002, 3 meses de atraso
    expect(e('2026-07')).toBe('SUSPENDER'); // 10000004, 5 meses
    expect(e(null)).toBe('SIN_PAGO');
    expect(e(null, HOY, true)).toBe('OK'); // 10000040 visita programada
  });

  it('AC-47: con la fecha simulada 2026-11-20, 10000003 está en OK', () => {
    expect(e('2026-12', '2026-11-20')).toBe('OK');
  });

  it('avisa cuando faltan N días o menos para vencer', () => {
    const con = (diasAviso: number) => estadoCobranza({ pagadoHasta: '2026-12', sinCobro: false, hoy: '2026-11-20', mesesGracia: 1, diasAviso, diaInicio: 1 });
    // spec 007 (D-8): vence el 2027-01-01 inclusive, así que faltan 42 días (antes 41 y 40)
    expect(con(42)).toBe('AVISAR');
    expect(con(41)).toBe('OK');
  });

  it('acepta pagado hasta como fecha del día 1', () => {
    expect(e('2026-11-01')).toBe('MOROSO');
  });

  it('AC-85: escolar con ciclo pagado hasta jul 2027', () => {
    expect(e('2027-07', '2027-06-10')).toBe('OK');
    expect(e('2027-07', '2027-07-20')).toBe('AVISAR');
    // spec 007 (D-8): el 1 del mes siguiente aún cubre; antes 08-01 era MOROSO y 09-01 SUSPENDER
    expect(e('2027-07', '2027-08-01')).toBe('AVISAR');
    expect(e('2027-07', '2027-08-02')).toBe('MOROSO');
    expect(e('2027-07', '2027-09-01')).toBe('MOROSO');
    expect(e('2027-07', '2027-09-02')).toBe('SUSPENDER');
  });

  it('la carga la forman OK, AVISAR y MOROSO activos', () => {
    expect(entraEnCarga('OK', 'activo')).toBe(true);
    expect(entraEnCarga('AVISAR', 'activo')).toBe(true);
    expect(entraEnCarga('MOROSO', 'activo')).toBe(true);
    expect(entraEnCarga('SUSPENDER', 'activo')).toBe(false);
    expect(entraEnCarga('SIN_PAGO', 'activo')).toBe(false);
    expect(entraEnCarga('OK', 'sacado')).toBe(false);
    expect(entraEnCarga('OK', 'pendiente_activar')).toBe(false);
    expect(entraEnCarga('OK', 'cancelado')).toBe(false);
  });

  // D-7/D-8: con D = 15 el día 15 sigue al corriente y el 16 ya es atraso (el texto original de AC-3 tenía 2027-02-15 = SUSPENDER).
  it('spec 007, AC-3: casos fijos anclados al día de inicio (gracia 1, aviso 7)', () => {
    const d = (pagadoHasta: string, hoy: string, diaInicio: number, mesesGracia = 1) =>
      estadoCobranza({ pagadoHasta, sinCobro: false, hoy, mesesGracia, diasAviso: 7, diaInicio });
    expect(d('2026-12', '2027-01-14', 15)).toBe('AVISAR');
    expect(d('2026-12', '2027-02-14', 15)).toBe('MOROSO');
    expect(d('2026-12', '2027-01-15', 15)).toBe('AVISAR');
    expect(d('2026-12', '2027-01-16', 15)).toBe('MOROSO');
    expect(d('2026-12', '2027-02-15', 15)).toBe('MOROSO');
    expect(d('2026-12', '2027-02-16', 15)).toBe('SUSPENDER');
    expect(d('2026-11', '2026-12-10', 15, 0)).toBe('AVISAR');
    expect(d('2026-12', '2026-12-10', 15)).toBe('OK');
    // discriminante: con día 1 los mismos casos dan otra cosa
    expect([d('2026-12', '2027-01-14', 1), d('2026-11', '2026-12-10', 1, 0), d('2026-12', '2027-02-14', 1)]).toEqual(['MOROSO', 'SUSPENDER', 'SUSPENDER']);
  });

  it('spec 007: estado con día D = estado con día 1 evaluado en hoy − (D − 1)', () => {
    let distintosDe1 = 0;
    for (const p of [...rangoMeses('2026-01', 15), null]) {
      for (let i = 0; i < 520; i += 3) {
        const hoy = sumarDias('2026-01-20', i);
        for (const dia of [1, 2, 15, 28]) {
          const e = (h: string, di: number) => estadoCobranza({ pagadoHasta: p, sinCobro: false, hoy: h, mesesGracia: 1, diasAviso: 7, diaInicio: di });
          expect(e(hoy, dia)).toBe(e(sumarDias(hoy, 1 - dia), 1));
          if (dia === 15 && e(hoy, 15) !== e(hoy, 1)) distintosDe1++;
        }
      }
    }
    expect(distintosDe1).toBeGreaterThan(0);
  });

  it('desfaseVencimiento: el día de inicio, también con día 1 (D-7)', () => {
    expect([1, 2, 15, 28].map(desfaseVencimiento)).toEqual([1, 2, 15, 28]);
    // con día 1: al corriente el 1 de enero quien pagó diciembre; atrasado desde el 2
    const d1 = (hoy: string) => estadoCobranza({ pagadoHasta: '2026-12', sinCobro: false, hoy, mesesGracia: 0, diasAviso: 7, diaInicio: 1 });
    expect([d1('2027-01-01'), d1('2027-01-02')]).toEqual(['AVISAR', 'SUSPENDER']);
  });

  it('spec 007: AVISAR dentro del periodo pagado, aunque el mes calendario ya sea el siguiente', () => {
    expect(periodoDe('2027-01-10', 15)).toBe('2026-12');
    expect(estadoCobranza({ pagadoHasta: '2026-12', sinCobro: false, hoy: '2027-01-10', mesesGracia: 1, diasAviso: 0, diaInicio: 15 })).toBe('AVISAR');
  });
});
