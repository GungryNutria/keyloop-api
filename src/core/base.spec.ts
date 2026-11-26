import { CICLOS_NORTE, TARIFA_NORTE } from '../../test/f1-core';
import { aplicarBp, ivaCentavos } from './dinero';
import {
  compararMeses,
  diasEntre,
  diferenciaMeses,
  esFecha,
  esMes,
  normalizarMes,
  rangoMeses,
  siguienteMes,
  sumarDias,
  sumarMeses,
  sumarMesesFecha,
  ultimoDiaDelMes,
} from './meses';
import { cicloQueContiene, mesesCobradosAnualidad, precioMensual, rangoVigenciaEscolar, tarifaVigente } from './precios';

describe('dinero', () => {
  it('el IVA se redondea al centavo con la mitad hacia arriba', () => {
    expect(ivaCentavos(32000, 1600)).toBe(5120);
    expect(ivaCentavos(1, 5000)).toBe(1); // 0.5 -> 1
    expect(ivaCentavos(3, 1600)).toBe(0); // 0.48 -> 0
    expect(aplicarBp(1050, 1000)).toBe(105);
    expect(ivaCentavos(0, 1600)).toBe(0);
  });
  it('rechaza montos no enteros o negativos', () => {
    expect(() => aplicarBp(1.5, 100)).toThrow(RangeError);
    expect(() => aplicarBp(-1, 100)).toThrow(RangeError);
    expect(() => aplicarBp(1, -1)).toThrow(RangeError);
  });
});

describe('meses', () => {
  it('suma, compara y resta meses cruzando años', () => {
    expect(sumarMeses('2026-11', 3)).toBe('2027-02');
    expect(sumarMeses('2027-01', -1)).toBe('2026-12');
    expect(siguienteMes('2026-12')).toBe('2027-01');
    expect(diferenciaMeses('2026-09', '2026-12')).toBe(3);
    expect(compararMeses('2026-12', '2026-11')).toBeGreaterThan(0);
    expect(rangoMeses('2026-11', 3)).toEqual(['2026-11', '2026-12', '2027-01']);
  });
  it('último día del mes, incluido febrero bisiesto', () => {
    expect(ultimoDiaDelMes('2026-12')).toBe('2026-12-31');
    expect(ultimoDiaDelMes('2028-02')).toBe('2028-02-29');
    expect(ultimoDiaDelMes('2027-02-10')).toBe('2027-02-28');
  });
  it('días entre fechas y validación', () => {
    expect(diasEntre('2026-11-24', '2026-12-31')).toBe(37);
    expect(esMes('2026-13')).toBe(false);
    expect(normalizarMes('2026-12-05')).toBe('2026-12');
    expect(() => normalizarMes('dic 2026')).toThrow(RangeError);
    expect(() => diasEntre('x', '2026-01-01')).toThrow(RangeError);
  });
});

describe('precios', () => {
  const v2 = { ...TARIFA_NORTE, vigenteDesde: '2027-01-01', mensualProveedor: 12000 };
  it('AC-42: la tarifa vigente es la última con vigente_desde <= fecha', () => {
    expect(tarifaVigente([TARIFA_NORTE, v2], '2026-12-05')).toBe(TARIFA_NORTE);
    expect(tarifaVigente([v2, TARIFA_NORTE], '2027-01-01')).toBe(v2);
    expect(tarifaVigente([v2], '2026-12-05')).toBeUndefined();
  });
  it('precio mensual por tipo; escolar y visita no tienen', () => {
    expect(precioMensual(TARIFA_NORTE, 'residente')).toBe(9000);
    expect(precioMensual(TARIFA_NORTE, 'proveedor')).toBe(11500);
    expect(precioMensual(TARIFA_NORTE, 'personal_especial')).toBe(0);
    expect(precioMensual(TARIFA_NORTE, 'escolar')).toBeNull();
    expect(precioMensual(TARIFA_NORTE, 'visita_programada')).toBeNull();
  });
  it('REQ-59: meses cobrados de la anualidad', () => {
    expect(mesesCobradosAnualidad(TARIFA_NORTE, 'efectivo', false)).toBe(11);
    expect(mesesCobradosAnualidad(TARIFA_NORTE, 'tarjeta', false)).toBe(12);
    expect(mesesCobradosAnualidad(TARIFA_NORTE, 'efectivo', true)).toBe(12);
  });
  it('REQ-95: el ciclo que contiene una fecha solo sirve para sugerir', () => {
    expect(cicloQueContiene(CICLOS_NORTE, '2026-12-05')?.nombre).toBe('2026-2027');
    expect(cicloQueContiene(CICLOS_NORTE, '2027-08-01')?.nombre).toBe('2027-2028');
    expect(cicloQueContiene(CICLOS_NORTE, '2026-07-31')).toBeUndefined();
    expect(cicloQueContiene(CICLOS_NORTE, '2028-08-01')).toBeUndefined();
  });
  it('REQ-96: rango de "Vigente hasta"', () => {
    expect(rangoVigenciaEscolar(null, '2026-12-05', 12)).toEqual({ inicio: '2026-12-05', min: '2026-12-06', max: '2027-12-05' });
    expect(rangoVigenciaEscolar('2027-07', '2026-12-05', 12)).toEqual({ inicio: '2027-08-01', min: '2027-08-01', max: '2028-08-01' });
    expect(rangoVigenciaEscolar('2026-12', '2026-12-31', 6)).toEqual({ inicio: '2027-01-01', min: '2027-01-01', max: '2027-07-01' }); // vence hoy
    expect(rangoVigenciaEscolar('2026-07', '2026-12-05', 12).inicio).toBe('2026-12-05'); // ya venció
    expect(rangoVigenciaEscolar(null, '2026-08-31', 6).max).toBe('2027-02-28'); // el día se ajusta al fin de mes
  });
});

describe('fechas', () => {
  it('suma días y meses con ajuste de fin de mes', () => {
    expect(sumarDias('2026-12-31', 1)).toBe('2027-01-01');
    expect(sumarDias('2027-03-01', -1)).toBe('2027-02-28');
    expect(sumarMesesFecha('2026-01-31', 1)).toBe('2026-02-28');
    expect(sumarMesesFecha('2026-12-05', 12)).toBe('2027-12-05');
    expect(sumarMesesFecha('2028-02-29', 12)).toBe('2029-02-28');
  });
  it('valida fechas reales', () => {
    expect(esFecha('2028-02-29')).toBe(true);
    expect(esFecha('2027-02-29')).toBe(false);
    expect(esFecha('2027-04-31')).toBe(false);
    expect(esFecha('2027-4-1')).toBe(false);
    expect(esFecha('')).toBe(false);
  });
});
