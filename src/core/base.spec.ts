import { CICLOS_NORTE, TARIFA_NORTE } from '../../test/f1-core';
import { aplicarBp, ivaCentavos } from './dinero';
import {
  compararMeses,
  diasEntre,
  diferenciaMeses,
  esFecha,
  esMes,
  finPeriodo,
  inicioPeriodo,
  normalizarMes,
  periodoDe,
  rangoMeses,
  siguienteMes,
  sumarDias,
  sumarMeses,
  sumarMesesFecha,
  ultimoDiaDelMes,
} from './meses';
import { cicloDeLaPrivada, cicloQueContiene, nombreDeCiclo, precioMensual, rangoVigenciaEscolar, tarifaVigente } from './precios';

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

describe('periodos anclados al día de inicio (spec 007, R-3)', () => {
  it('periodoDe: con día 1 es el mes calendario; con D el periodo va del día D al D − 1 del mes siguiente', () => {
    expect([periodoDe('2026-12-01', 1), periodoDe('2026-12-31', 1)]).toEqual(['2026-12', '2026-12']);
    expect([periodoDe('2026-12-14', 15), periodoDe('2026-12-15', 15), periodoDe('2027-01-14', 15), periodoDe('2027-01-15', 15)]).toEqual(['2026-11', '2026-12', '2026-12', '2027-01']);
    expect([periodoDe('2027-03-27', 28), periodoDe('2027-03-28', 28), periodoDe('2027-01-01', 2)]).toEqual(['2027-02', '2027-03', '2026-12']);
  });
  it('inicioPeriodo y finPeriodo, incluido febrero', () => {
    // D-8: acaba el día D del mes siguiente, inclusive
    expect([inicioPeriodo('2026-12', 1), finPeriodo('2026-12', 1), finPeriodo('2028-02', 1)]).toEqual(['2026-12-01', '2027-01-01', '2028-03-01']);
    expect([inicioPeriodo('2026-12', 15), finPeriodo('2026-12', 15)]).toEqual(['2026-12-15', '2027-01-15']);
    expect([inicioPeriodo('2027-02', 28), finPeriodo('2027-02', 28), finPeriodo('2027-01', 28)]).toEqual(['2027-02-28', '2027-03-28', '2027-02-28']);
  });
  it('periodoDe es consistente con inicio y fin; el día del fin ya es el periodo siguiente', () => {
    for (const dia of [1, 2, 15, 28]) {
      for (const m of rangoMeses('2027-11', 5)) {
        expect([dia, periodoDe(inicioPeriodo(m, dia), dia), periodoDe(sumarDias(finPeriodo(m, dia), -1), dia), periodoDe(finPeriodo(m, dia), dia)]).toEqual([dia, m, m, sumarMeses(m, 1)]);
        expect(periodoDe(sumarDias(inicioPeriodo(m, dia), -1), dia)).toBe(sumarMeses(m, -1));
      }
    }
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
  it('REQ-95: el ciclo que contiene una fecha solo sirve para sugerir', () => {
    expect(cicloQueContiene(CICLOS_NORTE, '2026-12-05')?.nombre).toBe('2026-2027');
    expect(cicloQueContiene(CICLOS_NORTE, '2027-08-01')?.nombre).toBe('2027-2028');
    expect(cicloQueContiene(CICLOS_NORTE, '2026-07-31')).toBeUndefined();
    expect(cicloQueContiene(CICLOS_NORTE, '2028-08-01')).toBeUndefined();
  });

  it('028 (S11): el ciclo de la privada es el que contiene hoy; si no, el próximo; si no, el último', () => {
    const c = (inicio: string, fin: string) => ({ inicio, fin });
    const [a, b, d] = [c('2025-08-25', '2026-07-10'), c('2026-08-31', '2027-07-09'), c('2027-08-30', '2028-07-07')];
    const elegido = (hoy: string) => cicloDeLaPrivada([d, a, b], hoy); // el orden de entrada no importa
    expect(['2026-08-31', '2026-12-05', '2027-07-09'].map(elegido)).toEqual([b, b, b]); // los bordes cuentan
    expect(['2025-01-01', '2026-08-01', '2027-07-10'].map(elegido)).toEqual([a, b, d]); // entre ciclos, el próximo
    expect(elegido('2030-01-01')).toBe(d); // todos terminaron
    expect(cicloDeLaPrivada([], '2026-12-05')).toBeNull();
  });

  it('028: el nombre sale de los años', () => {
    expect([nombreDeCiclo('2026-08-31', '2027-07-09'), nombreDeCiclo('2027-01-11', '2027-12-17')]).toEqual(['2026-2027', '2027']);
  });
  it('REQ-96: rango de "Vigente hasta"', () => {
    expect(rangoVigenciaEscolar(null, '2026-12-05', 12, 1)).toEqual({ inicio: '2026-12-05', min: '2026-12-06', max: '2027-12-05' });
    // spec 007 (D-4, D-8): lo pagado hasta jul cubre el 1 de ago, así que la nueva vigencia arranca el 2 (antes el 1)
    expect(rangoVigenciaEscolar('2027-07', '2026-12-05', 12, 1)).toEqual({ inicio: '2027-08-02', min: '2027-08-02', max: '2028-08-02' });
    expect(rangoVigenciaEscolar('2026-12', '2027-01-01', 6, 1)).toEqual({ inicio: '2027-01-02', min: '2027-01-02', max: '2027-07-02' }); // vence hoy
    expect(rangoVigenciaEscolar('2026-07', '2026-12-05', 12, 1).inicio).toBe('2026-12-05'); // ya venció
    expect(rangoVigenciaEscolar(null, '2026-08-31', 6, 1).max).toBe('2027-02-28'); // el día se ajusta al fin de mes
    // spec 007, D-4/D-8: con día 15 lo pagado cubre hasta el 15 del mes siguiente, inclusive
    expect(rangoVigenciaEscolar('2027-07', '2026-12-05', 12, 15)).toEqual({ inicio: '2027-08-16', min: '2027-08-16', max: '2028-08-16' });
    expect(rangoVigenciaEscolar('2026-11', '2026-12-10', 12, 15)).toEqual({ inicio: '2026-12-16', min: '2026-12-16', max: '2027-12-16' });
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
