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
    cortes: [], primerCorte: '2026-10-15', ...extra,
  };
};
const corte = (fecha: string, x: Partial<CorteDelDia> = {}): CorteDelDia => ({
  fecha, efectivoCobradoCentavos: 0, gastosEfectivoCentavos: 0, reembolsosEfectivoCentavos: 0, retiroCentavos: 0, diferenciaCentavos: 0, corregido: false, saldoInicialCorreccionCentavos: 0, ...x,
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
    expect(cortes).toEqual({ diasCerrados: 2, diasSinCerrar: 0, retiroCentavos: 300, faltantesCentavos: 5_000, sobrantesCentavos: 5_000, diasConCambios: 0, efectoPosteriorCentavos: 0, cortesCorregidos: 0, faltantesAlCerrarCentavos: 5_000, sobrantesAlCerrarCentavos: 5_000, cambioDesdeAntes: false });
    expect(armarPeriodo(entrada('mes', { ingresosPorDia: [], gastosPorDia: [] })).cortes).toEqual({ diasCerrados: 0, diasSinCerrar: 0, retiroCentavos: null, faltantesCentavos: null, sobrantesCentavos: null, diasConCambios: 0, efectoPosteriorCentavos: 0, cortesCorregidos: 0, faltantesAlCerrarCentavos: null, sobrantesAlCerrarCentavos: null, cambioDesdeAntes: false });
  });

  it('spec 057: con cortes corregidos, las diferencias vigentes y las de cuando se cerró; un faltante puede pasar a sobrante', () => {
    const cortes = [corte('2026-12-02', { corregido: true }), corte('2026-12-03', { diferenciaCentavos: 2_000, saldoInicialCorreccionCentavos: -50_000 }), corte('2026-12-04', { diferenciaCentavos: -300 })];
    const r = (x: CorteDelDia[]) => armarPeriodo(entrada('mes', { ingresosPorDia: [], gastosPorDia: [], cortes: x })).cortes;
    expect(r(cortes)).toMatchObject({ cortesCorregidos: 1, faltantesCentavos: 300, sobrantesCentavos: 2_000, faltantesAlCerrarCentavos: 48_300, sobrantesAlCerrarCentavos: 0, cambioDesdeAntes: false });
    // El corregido es de un periodo anterior: aquí solo se ve el que recibió el cambio.
    expect(r(cortes.slice(1))).toMatchObject({ cortesCorregidos: 0, faltantesAlCerrarCentavos: 48_300, cambioDesdeAntes: true });
  });

  it('un corte con cobro, gasto y devolución en efectivo iguales a lo vivo no tiene cambios; la devolución por transferencia no toca la caja', () => {
    const vivo = {
      ingresosPorDia: [{ fecha: '2026-12-02', metodo: 'efectivo' as const, centavos: 900, tickets: 1, emitidos: 2 }], gastosPorDia: [{ fecha: '2026-12-02', centavos: 200 }],
      reembolsosPorDia: [{ fecha: '2026-12-02', metodo: 'efectivo' as const, centavos: 300 }, { fecha: '2026-12-02', metodo: 'transferencia' as const, centavos: 50 }],
    };
    const guardado = { efectivoCobradoCentavos: 900, gastosEfectivoCentavos: 200, reembolsosEfectivoCentavos: 300 };
    const con = (x: Partial<CorteDelDia>) => armarPeriodo(entrada('mes', { ...vivo, cortes: [corte('2026-12-02', { ...guardado, ...x })] }));
    const r = con({});
    expect([r.cortes.diasConCambios, r.cortes.efectoPosteriorCentavos]).toEqual([0, 0]);
    expect(r.filas[1]).toMatchObject({ cobradoCentavos: 900, gastosCentavos: 200, devolucionesCentavos: 350, netoCentavos: 350, tickets: 2, cortes: 1, diasSinCerrar: 0 });
    expect([r.tickets, r.resultados.granTotal]).toEqual([2, 350]);
    // Cada parte por separado, con su signo: lo vivo menos lo guardado.
    const efectos = [con({ efectivoCobradoCentavos: 800 }), con({ gastosEfectivoCentavos: 210 }), con({ reembolsosEfectivoCentavos: 290 })].map((x) => [x.cortes.diasConCambios, x.cortes.efectoPosteriorCentavos]);
    expect(efectos).toEqual([[1, 100], [1, 10], [1, -10]]);
  });

  it('un cobro anulado y un gasto cancelado del mismo monto dejan efecto 0, pero el día cuenta como cambiado', () => {
    const { cortes } = armarPeriodo(entrada('mes', { ingresosPorDia: [], gastosPorDia: [], cortes: [corte('2026-12-02', { efectivoCobradoCentavos: 700, gastosEfectivoCentavos: 700 })] }));
    expect([cortes.diasConCambios, cortes.efectoPosteriorCentavos]).toEqual([1, 0]);
  });

  const cobro = (fecha: string, metodo: 'efectivo' | 'tarjeta' | 'en_linea', centavos = 100) => ({ fecha, metodo, centavos, tickets: centavos ? 1 : 0, emitidos: 1 });

  it('sin cerrar: solo días anteriores a hoy con efectivo, aunque entrara $0; ni hoy ni un día con solo tarjeta, transferencia o en línea', () => {
    const { cortes, filas } = armarPeriodo(entrada('mes', {
      ingresosPorDia: [cobro('2026-12-01', 'efectivo'), cobro('2026-12-02', 'tarjeta'), cobro('2026-12-03', 'en_linea'), cobro('2026-12-07', 'efectivo', 0), cobro(FECHA, 'efectivo')],
      gastosPorDia: [{ fecha: '2026-12-04', centavos: 1 }], reembolsosPorDia: [{ fecha: '2026-12-05', metodo: 'efectivo', centavos: 1 }, { fecha: '2026-12-06', metodo: 'transferencia', centavos: 1 }],
    }));
    expect(filas.filter((f) => f.diasSinCerrar === 1).map((f) => f.clave)).toEqual(['2026-12-01', '2026-12-04', '2026-12-05', '2026-12-07']);
    expect(cortes.diasSinCerrar).toBe(4);
  });

  it('sin cerrar empieza después del primer cierre de la privada; si nunca ha cerrado, 0', () => {
    const ingresosPorDia = ['2026-05-10', '2026-06-14', '2026-06-15', '2026-06-16', '2026-08-01', '2026-08-02'].map((f) => cobro(f, 'efectivo'));
    const de = (primerCorte: string | null) => armarPeriodo(entrada('anio', { ingresosPorDia, gastosPorDia: [], primerCorte, cortes: primerCorte ? [corte(primerCorte, { efectivoCobradoCentavos: 100 })] : [] }));
    const r = de('2026-06-15');
    expect(r.filas.filter((f) => f.diasSinCerrar > 0).map((f) => [f.clave, f.diasSinCerrar])).toEqual([['2026-06', 1], ['2026-08', 2]]);
    expect(r.cortes.diasSinCerrar).toBe(3);
    expect(de(null).cortes.diasSinCerrar).toBe(0);
  });

  it('un día fuera del periodo es un error de programación', () => {
    expect(() => armarPeriodo(entrada('mes', { cortes: [corte('2026-11-30')] }))).toThrow(RangeError);
  });
});
