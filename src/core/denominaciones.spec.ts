import { DENOMINACIONES, desgloseDe, filasDesglose, MAX_PIEZAS, mismoDesglose, saldoDesglose, sumaDesglose } from './denominaciones';

const f = (denominacionCentavos: number, cantidad: number) => ({ denominacionCentavos, cantidad });

describe('denominaciones (spec 053, D4, R-1)', () => {
  it('el catálogo es el del Chief: billetes de 1000 a 20, monedas de 10 a 50¢ y ninguna moneda de 20', () => {
    expect(DENOMINACIONES.map((d) => d / 100)).toEqual([1000, 500, 200, 100, 50, 20, 10, 5, 2, 1, 0.5]);
  });

  it('AC-1: 3 de $200 + 50 monedas de $5 = $850.00', () => {
    expect(sumaDesglose(desgloseDe('x', [f(20_000, 3), f(500, 50)]))).toBe(85_000);
  });

  it('quita los ceros, ordena de mayor a menor y una lista vacía vale 0', () => {
    const d = desgloseDe('x', [f(50, 3), f(200, 0), f(100_000, 1)]);
    expect(d).toEqual({ '50': 3, '100000': 1 });
    expect(filasDesglose(d)).toEqual([f(100_000, 1), f(50, 3)]);
    expect(sumaDesglose(desgloseDe('x', []))).toBe(0);
  });

  it.each<[string, { denominacionCentavos: number; cantidad: number }[], boolean]>([
    ['fuera del catálogo', [f(2_500, 1)], false],
    ['repetida', [f(500, 1), f(500, 0)], false],
    ['fracción', [f(500, 1.5)], false],
    ['negativa sin signo', [f(500, -1)], false],
    ['más del tope', [f(500, MAX_PIEZAS + 1)], true],
  ])('DESGLOSE_INVALIDO: %s', (_, filas, conSigno) => {
    expect(() => desgloseDe('contadoDesglose', filas, conSigno)).toThrow(expect.objectContaining({ codigo: 'DESGLOSE_INVALIDO', detalles: { campo: 'contadoDesglose', denominacionCentavos: filas[0].denominacionCentavos } }));
  });

  it('con signo acepta quitar piezas; el saldo es contado − retiro + ajuste por denominación', () => {
    const ajuste = desgloseDe('x', [f(5_000, -1), f(1_000, 5)], true);
    expect(sumaDesglose(ajuste)).toBe(0);
    expect(saldoDesglose({ '5000': 3, '50': 1 }, { '5000': 2 }, ajuste)).toEqual({ '1000': 5, '50': 1 });
    expect([mismoDesglose(ajuste, { '1000': 5, '5000': -1 }), mismoDesglose(ajuste, {})]).toEqual([true, false]);
  });
});
