import { entradaF1, FECHA } from '../../../test/escenarios/reporte-f1';
import type { CorteDelDia } from '../cierres/movimientos';
import { armarReporte } from './armar';
import { armarPeriodo, type EntradaPeriodo } from './armar-periodo';

/** Las cifras F1 de Día (dic 2026, hoy = 14) como entrada de Mes o Año. */
const entrada = (tipo: 'mes' | 'anio', extra: Partial<EntradaPeriodo> = {}): EntradaPeriodo => {
  const f1 = entradaF1();
  const desde = tipo === 'mes' ? '2026-12-01' : '2026-01-01';
  return {
    tipo, periodo: desde.slice(0, tipo === 'mes' ? 7 : 4), desde, hasta: FECHA, hoy: FECHA, privada: f1.privada, empresa: f1.empresa, zonaHoraria: f1.zonaHoraria, datosDesde: f1.datosDesde,
    metodosActivos: f1.metodosActivos, ingresosPorDia: f1.ingresosPorDia.filter((x) => x.fecha >= desde).map((x) => ({ ...x, emitidos: x.tickets })), gastosPorDia: f1.gastosPorDia.filter((x) => x.fecha >= desde),
    cortes: [], ...extra,
  };
};
const corte = (fecha: string, x: Partial<CorteDelDia> = {}): CorteDelDia => ({
  fecha, efectivoCobradoCentavos: 0, gastosEfectivoCentavos: 0, reembolsosEfectivoCentavos: 0, retiroCentavos: 0, diferenciaCentavos: 0, ...x,
});
const suma = <T>(xs: T[], de: (x: T) => number) => xs.reduce((s, x) => s + de(x), 0);

describe('armarPeriodo (spec 054)', () => {
  it.each([['mes', 'mtd', 14], ['anio', 'ytd', 12]] as const)('cuadres 1 a 3: %s = %s de Día y la suma de sus filas', (tipo, columna, filas) => {
    const r = armarPeriodo(entrada(tipo));
    const dia = armarReporte(entradaF1());
    expect([r.resultados, r.formaDePago]).toEqual([dia.resultados[columna], dia.formaDePago[columna]]);
    expect(r.filas).toHaveLength(filas);
    expect([suma(r.filas, (f) => f.cobradoCentavos), -suma(r.filas, (f) => f.gastosCentavos)]).toEqual(r.resultados.totalesColumna);
    expect(suma(r.filas, (f) => f.netoCentavos)).toBe(r.resultados.granTotal);
    expect([r.enCurso, r.desde, r.hasta]).toEqual([true, tipo === 'mes' ? '2026-12-01' : '2026-01-01', FECHA]);
  });

  it('un faltante y un sobrante del mismo monto no se cancelan; sin días cerrados, retiro y diferencias son nulos', () => {
    const { cortes } = armarPeriodo(entrada('mes', { ingresosPorDia: [], gastosPorDia: [], cortes: [corte('2026-12-02', { diferenciaCentavos: -5_000, retiroCentavos: 100 }), corte('2026-12-03', { diferenciaCentavos: 5_000, retiroCentavos: 200 })] }));
    expect(cortes).toEqual({ diasCerrados: 2, diasSinCerrar: 0, retiroCentavos: 300, faltantesCentavos: 5_000, sobrantesCentavos: 5_000, diasConCambios: 0, efectoPosteriorCentavos: 0 });
    expect(armarPeriodo(entrada('mes', { ingresosPorDia: [], gastosPorDia: [] })).cortes).toEqual({ diasCerrados: 0, diasSinCerrar: 0, retiroCentavos: null, faltantesCentavos: null, sobrantesCentavos: null, diasConCambios: 0, efectoPosteriorCentavos: 0 });
  });

  it('un cobro anulado y un gasto cancelado del mismo monto dejan efecto 0, pero el día cuenta como cambiado', () => {
    const { cortes } = armarPeriodo(entrada('mes', { ingresosPorDia: [], gastosPorDia: [], cortes: [corte('2026-12-02', { efectivoCobradoCentavos: 700, gastosEfectivoCentavos: 700 })] }));
    expect([cortes.diasConCambios, cortes.efectoPosteriorCentavos]).toEqual([1, 0]);
  });

  it('sin cerrar: solo días anteriores a hoy con efectivo; ni hoy ni un día con solo tarjeta, transferencia o en línea', () => {
    const cobro = (fecha: string, metodo: 'efectivo' | 'tarjeta' | 'en_linea') => ({ fecha, metodo, centavos: 100, tickets: 1, emitidos: 1 });
    const { cortes } = armarPeriodo(entrada('mes', {
      ingresosPorDia: [cobro('2026-12-01', 'efectivo'), cobro('2026-12-02', 'tarjeta'), cobro('2026-12-03', 'en_linea'), cobro(FECHA, 'efectivo')],
      gastosPorDia: [{ fecha: '2026-12-04', centavos: 1 }], reembolsosPorDia: [{ fecha: '2026-12-05', metodo: 'efectivo', centavos: 1 }, { fecha: '2026-12-06', metodo: 'transferencia', centavos: 1 }],
    }));
    expect(cortes.diasSinCerrar).toBe(3); // 1, 4 y 5
  });

  it('un día fuera del periodo es un error de programación', () => {
    expect(() => armarPeriodo(entrada('mes', { cortes: [corte('2026-11-30')] }))).toThrow(RangeError);
  });
});
