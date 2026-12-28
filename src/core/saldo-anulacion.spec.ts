import { ErrorNegocio } from './errores';
import { aplicarSaldo, decidirDevolucion } from './saldo-anulacion';

const falla = (f: () => unknown): [string, Record<string, unknown> | undefined] => {
  try {
    f();
  } catch (e) {
    if (e instanceof ErrorNegocio) return [e.codigo, e.detalles];
    throw e;
  }
  throw new Error('no falló');
};

describe('decidirDevolucion (spec 043)', () => {
  it('de $0 a lo cobrado; con $0 no hay método', () => {
    expect(decidirDevolucion(54000, { montoCentavos: 4000, metodo: 'efectivo' })).toEqual({ montoCentavos: 4000, metodo: 'efectivo' });
    expect(decidirDevolucion(54000, { montoCentavos: 54000, metodo: 'transferencia' })).toEqual({ montoCentavos: 54000, metodo: 'transferencia' });
    expect(decidirDevolucion(54000, { montoCentavos: 0, metodo: 'efectivo' })).toEqual({ montoCentavos: 0, metodo: null });
  });
  it('sin decidir, de más, sin método o con un monto raro se rechaza', () => {
    expect(falla(() => decidirDevolucion(54000, undefined))).toEqual(['DEVOLUCION_REQUERIDA', { maximoCentavos: 54000 }]);
    expect(falla(() => decidirDevolucion(54000, { montoCentavos: 54001, metodo: 'efectivo' }))).toEqual(['DEVOLUCION_EXCEDE', { maximoCentavos: 54000 }]);
    expect(falla(() => decidirDevolucion(54000, { montoCentavos: 1 }))[0]).toBe('METODO_REQUERIDO');
    expect(falla(() => decidirDevolucion(54000, { montoCentavos: 1, metodo: 'tarjeta' as never }))[0]).toBe('METODO_REQUERIDO');
    expect(falla(() => decidirDevolucion(54000, { montoCentavos: -1 }))[0]).toBe('MONTO_INVALIDO');
    expect(falla(() => decidirDevolucion(54000, { montoCentavos: 1.5 }))[0]).toBe('MONTO_INVALIDO');
  });
});

describe('aplicarSaldo (spec 043)', () => {
  it.each([
    [50000, 50000, { aplicadoCentavos: 50000, porCobrarCentavos: 0, porDevolverCentavos: 0 }],
    [60000, 54000, { aplicadoCentavos: 54000, porCobrarCentavos: 6000, porDevolverCentavos: 0 }],
    [30000, 54000, { aplicadoCentavos: 30000, porCobrarCentavos: 0, porDevolverCentavos: 24000 }],
    [30000, 0, { aplicadoCentavos: 0, porCobrarCentavos: 30000, porDevolverCentavos: 0 }],
  ])('ticket de %i con saldo de %i', (total, saldo, esperado) => {
    expect(aplicarSaldo(total, saldo)).toEqual(esperado);
  });
  it('un dato derivado inválido es un error de programación', () => {
    expect(() => aplicarSaldo(100, -1)).toThrow(RangeError);
    expect(() => aplicarSaldo(1.5, 0)).toThrow(RangeError);
  });
});
