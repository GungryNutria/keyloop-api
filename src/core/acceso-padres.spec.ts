import { esPadreDeFamilia, fueraPorAccesoPadres, motivoEntrada } from './acceso-padres';

describe('acceso de padres de familia (spec 028)', () => {
  const padre = { tipo: 'escolar', puesto: 'padre de familia' };
  const sinPuesto = { tipo: 'escolar', puesto: null };
  const docente = { tipo: 'escolar', puesto: 'docente' };

  it('S2: padre y puesto nulo cuentan como padre; el docente nunca', () => {
    expect([padre, sinPuesto, docente].map(esPadreDeFamilia)).toEqual([true, true, false]);
  });

  it('S2: los demás tipos nunca, aunque conserven un puesto de cuando eran escolares', () => {
    for (const tipo of ['residente', 'proveedor', 'visita_programada', 'personal_especial']) {
      for (const puesto of [null, 'padre de familia', 'docente']) expect(fueraPorAccesoPadres(true, { tipo, puesto })).toBe(false);
    }
  });

  it('AC-1 y AC-2: solo encendido deja fuera a los padres', () => {
    expect([padre, sinPuesto, docente].map((t) => fueraPorAccesoPadres(true, t))).toEqual([true, true, false]);
    expect([padre, sinPuesto, docente].map((t) => fueraPorAccesoPadres(false, t))).toEqual([false, false, false]);
  });

  describe('motivo de entrada', () => {
    const generadaEn = new Date('2026-12-05T12:00:00Z');
    const antes = new Date('2026-12-01T12:00:00Z');
    const despues = new Date('2026-12-06T12:00:00Z');

    it('nuevo: sin carga anterior o con el TAG posterior a ella', () => {
      expect(motivoEntrada(antes, padre, null)).toBe('nuevo');
      expect(motivoEntrada(despues, padre, { generadaEn, padresSuspendidos: true })).toBe('nuevo');
    });

    it('el padre que vuelve tras una carga con el switch encendido no dice «pagó»; sin el switch o si no es padre, sí', () => {
      expect(motivoEntrada(antes, padre, { generadaEn, padresSuspendidos: true })).toBe('acceso de padres reabierto');
      expect(motivoEntrada(antes, sinPuesto, { generadaEn, padresSuspendidos: true })).toBe('acceso de padres reabierto');
      expect(motivoEntrada(antes, padre, { generadaEn, padresSuspendidos: false })).toBe('pagó');
      expect(motivoEntrada(antes, { tipo: 'residente', puesto: null }, { generadaEn, padresSuspendidos: true })).toBe('pagó');
    });

    it('el que era padre (o sin puesto) en la carga anterior y ahora es docente vuelve por la marca; el que ya era docente, porque pagó', () => {
      const conSwitch = { generadaEn, padresSuspendidos: true };
      expect(motivoEntrada(antes, docente, conSwitch, null)).toBe('marcado como personal escolar');
      expect(motivoEntrada(antes, docente, conSwitch, 'padre de familia')).toBe('marcado como personal escolar');
      expect(motivoEntrada(antes, docente, conSwitch)).toBe('pagó');
      expect(motivoEntrada(antes, docente, { generadaEn, padresSuspendidos: false }, null)).toBe('pagó');
      expect(motivoEntrada(antes, padre, conSwitch, 'docente')).toBe('pagó'); // entonces no estaba fuera por el switch
    });
  });
});
