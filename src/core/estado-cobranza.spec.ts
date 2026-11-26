import { HOY } from '../../test/f1-core';
import { entraEnCarga, estadoCobranza } from './estado-cobranza';

const e = (pagadoHasta: string | null, hoy = HOY, sinCobro = false) =>
  estadoCobranza({ pagadoHasta, sinCobro, hoy, mesesGracia: 1, diasAviso: 7 });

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
    const con = (diasAviso: number) => estadoCobranza({ pagadoHasta: '2026-12', sinCobro: false, hoy: '2026-11-20', mesesGracia: 1, diasAviso });
    expect(con(41)).toBe('AVISAR'); // faltan 41 días
    expect(con(40)).toBe('OK');
  });

  it('acepta pagado hasta como fecha del día 1', () => {
    expect(e('2026-11-01')).toBe('MOROSO');
  });

  it('AC-85: escolar con ciclo pagado hasta jul 2027', () => {
    expect(e('2027-07', '2027-06-10')).toBe('OK');
    expect(e('2027-07', '2027-07-20')).toBe('AVISAR');
    expect(e('2027-07', '2027-08-01')).toBe('MOROSO');
    expect(e('2027-07', '2027-09-01')).toBe('SUSPENDER');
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
});
