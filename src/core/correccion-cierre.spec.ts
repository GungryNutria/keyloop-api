import { ajustarSaldo, type CifrasCierre } from './cierre';
import { corregirCorte, exigirEfectivo, noCorregible, piezasDeCorreccion, recibirCorreccion } from './correccion-cierre';
import { MAX_PIEZAS, type Desglose } from './denominaciones';
import { ErrorNegocio } from './errores';

const falla = (f: () => unknown): ErrorNegocio => {
  try {
    f();
  } catch (e) {
    if (e instanceof ErrorNegocio) return e;
    throw e;
  }
  throw new Error('no falló');
};
const filas = (d: Desglose) => Object.entries(d).map(([k, cantidad]) => ({ denominacionCentavos: Number(k), cantidad }));
/** Contado $1,500 (2 de $500 y 5 de $100), retiro de un billete de $500. */
const corte = (x: Partial<CifrasCierre> = {}): CifrasCierre => ({
  saldoInicial: 0, efectivoCobrado: 150_000, gastosEfectivo: 0, esperado: 150_000, contado: 150_000, diferencia: 0, retiroBanco: 50_000, saldoCalculado: 100_000, ajusteSaldo: 0, saldoAContinuar: 100_000,
  observaciones: null, desglose: { contado: { '50000': 2, '10000': 5 }, retiro: { '50000': 1 }, retiroRecibe: 'x', ajuste: null }, ...x,
});

describe('corregir un corte cerrado (spec 057)', () => {
  it('las piezas: de un solo signo y suman el monto', () => {
    expect(piezasDeCorreccion(-70_000, filas({ '50000': -1, '10000': -2 }))).toEqual({ '50000': -1, '10000': -2 });
    expect(piezasDeCorreccion(5_000, filas({ '5000': 1 }))).toEqual({ '5000': 1 });
    expect(falla(() => piezasDeCorreccion(100, undefined)).codigo).toBe('DESGLOSE_REQUERIDO');
    expect(falla(() => piezasDeCorreccion(100, filas({ '100': 0 }))).codigo).toBe('DESGLOSE_REQUERIDO');
    expect(falla(() => piezasDeCorreccion(40_000, filas({ '50000': 1, '10000': -1 }))).codigo).toBe('DESGLOSE_INVALIDO');
    expect(falla(() => piezasDeCorreccion(-100, filas({ '100': 1 })))).toMatchObject({ codigo: 'DESGLOSE_NO_COINCIDE', detalles: { desgloseCentavos: 100, declaradoCentavos: -100 } });
  });

  it('cambia el saldo y acumula; deshacerla la deja sin corrección', () => {
    const una = corregirCorte(corte(), { '10000': -2 });
    expect(una).toEqual({ ...corte(), saldoAContinuar: 80_000, correccion: { centavos: -20_000, desglose: { '10000': -2 } } });
    const dos = corregirCorte(una, { '10000': -1, '50000': -1 });
    expect(dos).toMatchObject({ saldoAContinuar: 20_000, correccion: { centavos: -80_000, desglose: { '10000': -3, '50000': -1 } } });
    expect(corregirCorte(una, { '10000': 2 })).toEqual({ ...corte(), correccion: undefined });
  });

  it('no quita piezas que no quedaron, contando retiro, ajuste y correcciones anteriores', () => {
    expect(falla(() => corregirCorte(corte(), { '50000': -2 }))).toMatchObject({ codigo: 'CORRECCION_MAYOR_QUE_SALDO', detalles: { denominaciones: [{ denominacionCentavos: 50_000, enCaja: 1, correccion: -2 }] } });
    const ajustado = ajustarSaldo(corte(), -40_000, 'x', { '10000': -4 }).cifras;
    expect(ajustado.saldoAContinuar).toBe(60_000);
    expect(corregirCorte(ajustado, { '10000': -1 }).saldoAContinuar).toBe(50_000);
    expect(falla(() => corregirCorte(ajustado, { '10000': -2 })).codigo).toBe('CORRECCION_MAYOR_QUE_SALDO');
  });

  it('el ajuste conserva la corrección y no la cuenta; tampoco deja piezas en negativo con ella', () => {
    const c = corregirCorte(corte(), { '10000': -2 });
    expect(ajustarSaldo(c, -30_000, 'x', { '10000': -3 }).cifras).toMatchObject({ ajusteSaldo: -30_000, saldoAContinuar: 50_000, correccion: c.correccion });
    expect(falla(() => ajustarSaldo(c, -40_000, 'x', { '10000': -4 })).codigo).toBe('AJUSTE_MAYOR_QUE_SALDO');
  });

  it('las piezas acumuladas tienen tope', () => {
    const c = corregirCorte(corte(), { '50': MAX_PIEZAS });
    expect(falla(() => corregirCorte(c, { '50': 1 })).codigo).toBe('DESGLOSE_INVALIDO');
  });

  it('el corte siguiente: inicial y esperado +X, diferencia −X, y su saldo igual', () => {
    expect(recibirCorreccion(corte(), -50_000)).toEqual(corte({ saldoInicial: -50_000, esperado: 100_000, diferencia: 50_000 }));
  });

  it('sin desglose no se corrige, ni si el siguiente no lo tiene', () => {
    const viejo = corte({ desglose: undefined });
    expect([noCorregible(corte(), null), noCorregible(corte(), corte()), noCorregible(viejo, null), noCorregible(corte(), viejo)]).toEqual([null, null, 'sin_desglose', 'siguiente_sin_desglose']);
    expect(falla(() => corregirCorte(viejo, { '100': 1 })).codigo).toBe('CORTE_SIN_DESGLOSE');
  });

  it('el efectivo que queda: el máximo nunca es negativo', () => {
    expect(() => [exigirEfectivo(500, 500), exigirEfectivo(0, -10), exigirEfectivo(-5, -10)]).not.toThrow();
    expect(falla(() => exigirEfectivo(501, 500))).toMatchObject({ codigo: 'EFECTIVO_INSUFICIENTE', detalles: { maximoCentavos: 500 } });
    expect(falla(() => exigirEfectivo(1, -300)).detalles).toEqual({ maximoCentavos: 0 });
  });
});
