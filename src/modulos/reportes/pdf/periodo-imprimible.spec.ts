import type { FilaPeriodoDto, ReportePeriodoDto } from '../periodo.dto';
import { periodoImprimible } from './periodo-imprimible';

const fila = (clave: string, x: Partial<FilaPeriodoDto> = {}): FilaPeriodoDto => ({
  clave, efectivoCentavos: 0, tarjetaCentavos: 0, transferenciaCentavos: 0, enLineaCentavos: 0, cobradoCentavos: 0, gastosCentavos: 0, devolucionesCentavos: 0, netoCentavos: 0, tickets: 0, cortes: 0, diasSinCerrar: 0, ...x,
});
const efectivo = (centavos: number) => ({ efectivoCentavos: centavos, cobradoCentavos: centavos, netoCentavos: centavos, tickets: 1 });
/** Un reporte ya armado: aquí no se comprueba ningún cuadre, solo cómo se escribe. */
const reporte = (x: Partial<ReportePeriodoDto> = {}, cortes: Partial<ReportePeriodoDto['cortes']> = {}): ReportePeriodoDto => ({
  tipo: 'mes', periodo: '2026-12', desde: '2026-12-01', hasta: '2026-12-14', hoy: '2026-12-14', enCurso: true, privada: { id: 'p', nombre: 'Demo Norte' }, empresa: 'Accesos Demo', zonaHoraria: 'America/Mexico_City',
  datosDesde: '2026-10-01', metodos: ['efectivo'], resultados: { filas: [{ etiqueta: 'efectivo', valores: [500, -200], total: 300 }], totalesColumna: [500, -200], granTotal: 300 },
  formaDePago: { segmentos: [{ metodo: 'efectivo', centavos: 500, porcentajeDecimas: 1000 }], granTotalCentavos: 500 }, tickets: 1,
  cortes: { diasCerrados: 0, diasSinCerrar: 0, retiroCentavos: null, faltantesCentavos: null, sobrantesCentavos: null, diasConCambios: 0, efectoPosteriorCentavos: 0, cortesCorregidos: 0, faltantesAlCerrarCentavos: null, sobrantesAlCerrarCentavos: null, cambioDesdeAntes: false, ...cortes }, filas: [], ...x,
});
const imprimir = (r: ReportePeriodoDto) => periodoImprimible(r, { generadoEl: { fecha: '2026-12-15', hora: '08:12' }, generadoPor: 'super.norte' });
const texto = (tramos: { texto: string }[]) => tramos.map((t) => t.texto).join('');

describe('periodoImprimible (spec 054)', () => {
  it('«Sin cerrar» sale de diasSinCerrar, no de los montos', () => {
    const { filas } = imprimir(reporte({
      filas: [
        fila('2026-12-01', { ...efectivo(500), gastosCentavos: 200 }), // antes del primer cierre: con efectivo, pero no falta su corte
        fila('2026-12-02', { devolucionesCentavos: 300, netoCentavos: -300, diasSinCerrar: 1 }), // solo una devolución en efectivo
        fila('2026-12-03', { cortes: 1 }),
        fila('2026-12-04'),
        fila('2026-12-14', efectivo(500)),
      ],
    })).renglones;
    expect(filas.map((f) => [f.celdas[0], f.celdas.at(-1), f.sinCerrar, f.vacia])).toEqual([
      ['mar 1', '—', false, false], ['mié 2', 'Sin cerrar', true, false], ['jue 3', 'Cerrado', false, false], ['vie 4', '—', false, true], ['lun 14', 'En curso', false, false],
    ]);
    expect(filas[0].celdas).toEqual(['mar 1', '$5.00', '$5.00', '–$2.00', '$5.00', '1', '—']);
    expect(filas[2].celdas).toEqual(['jue 3', '$0.00', '$0.00', '$0.00', '$0.00', '0', 'Cerrado']);
    expect(filas[3].celdas.slice(1)).toEqual(Array(6).fill('—'));
  });

  it('spec 057: cortes corregidos: solo nombra lo que cambió, y avisa si la corrección es de antes del periodo', () => {
    const parrafos = (c: Partial<ReportePeriodoDto['cortes']>, x: Partial<ReportePeriodoDto> = {}) =>
      imprimir(reporte(x, { diasCerrados: 3, retiroCentavos: 0, faltantesCentavos: 0, sobrantesCentavos: 200, faltantesAlCerrarCentavos: 0, sobrantesAlCerrarCentavos: 200, ...c })).cortes.parrafos.map(texto);
    const YA = 'Retiros y diferencias de 3 días, ya con las correcciones.';
    expect(parrafos({ cortesCorregidos: 1 })).toEqual([YA, '1 corte corregido.']);
    expect(parrafos({ cortesCorregidos: 1, faltantesAlCerrarCentavos: 50_000 })).toEqual([YA, '1 corte corregido. Al cerrar, los faltantes eran $500.00.']);
    expect(parrafos({ cortesCorregidos: 2, faltantesAlCerrarCentavos: 50_000, sobrantesAlCerrarCentavos: 0 })).toEqual([YA, '2 cortes corregidos. Al cerrar, los faltantes eran $500.00 y los sobrantes eran $0.00.']);
    expect(parrafos({ cambioDesdeAntes: true, sobrantesAlCerrarCentavos: 0 })).toEqual([YA, 'Cambió por una corrección de un corte anterior a este mes. Al cerrar, los sobrantes eran $0.00.']);
    expect(parrafos({ cambioDesdeAntes: true }, { tipo: 'anio', periodo: '2026' })[1]).toBe('Cambió por una corrección de un corte anterior a este año.');
    // Las dos cosas a la vez: las dos frases.
    expect(parrafos({ cortesCorregidos: 2, cambioDesdeAntes: true, faltantesAlCerrarCentavos: 50_000 })).toEqual([YA, '2 cortes corregidos. Cambió por una corrección de un corte anterior a este mes. Al cerrar, los faltantes eran $500.00.']);
    expect(parrafos({ cortesCorregidos: 1, cambioDesdeAntes: true }, { tipo: 'anio', periodo: '2026' })[1]).toBe('1 corte corregido. Cambió por una corrección de un corte anterior a este año.');
    expect(parrafos({})).toEqual(['Lo que se guardó al cerrar 3 días.']);
  });

  it('textos de los cortes: sin ninguno cerrado, uno y varios; los días sin cerrar dicen «con efectivo»', () => {
    const cortes = (c: Partial<ReportePeriodoDto['cortes']>) => imprimir(reporte({}, c)).cortes;
    const ninguno = cortes({ diasSinCerrar: 1 });
    expect(ninguno.filas).toEqual([['Retiros para corte', '—'], ['Faltantes', '—'], ['Sobrantes', '—']]);
    expect(ninguno.parrafos.map(texto)).toEqual(['Sin días cerrados: no hay retiros ni diferencias que mostrar. 1 día con efectivo sin cerrar; lo cobrado y los gastos sí están sumados.']);
    const uno = cortes({ diasCerrados: 1, retiroCentavos: 0, faltantesCentavos: 0, sobrantesCentavos: 0, diasConCambios: 1, efectoPosteriorCentavos: -4_550 });
    expect(uno.filas.map(([, v]) => v)).toEqual(['$0.00', '$0.00', '$0.00']);
    expect(uno.parrafos.map(texto)).toEqual(['Lo que se guardó al cerrar un día.', '1 día con cambios después del cierre: –$45.50 en efectivo, ya en el neto.']);
    expect(cortes({ diasCerrados: 2, diasConCambios: 2 }).parrafos.map(texto)).toEqual(['Lo que se guardó al cerrar 2 días.', '2 días con cambios después del cierre: $0.00 en efectivo, ya en el neto.']);
    expect(texto(imprimir(reporte({}, { diasSinCerrar: 4 })).encabezado.estado)).toBe('Accesos Demo · Demo Norte · 1 al 14 dic 2026 · Mes en curso · 4 días con efectivo sin cerrar');
  });

  it('lo anterior a datosDesde va en un renglón, sin esconder ninguna fila con movimiento; en Año, los días cerrados', () => {
    const meses = (n: number, x: Partial<FilaPeriodoDto> = {}) => Array.from({ length: n }, (_, i) => fila(`2026-${String(i + 1).padStart(2, '0')}`, i === n - 1 ? { ...efectivo(500), cortes: 3, diasSinCerrar: 2 } : i === 0 ? x : {}));
    const anio = (filas: FilaPeriodoDto[], datosDesde: string | null) => imprimir(reporte({ tipo: 'anio', periodo: '2026', desde: '2026-01-01', filas, datosDesde }));
    const primeras = (r: ReturnType<typeof anio>) => r.renglones.filas.map((f) => f.celdas[0]);
    const r = anio(meses(5), '2026-04-10');
    expect(primeras(r)).toEqual(['Enero a marzo', 'Abril', 'Mayo']);
    expect(r.renglones.filas[2]).toMatchObject({ sinCerrar: false, celdas: ['Mayo', '$5.00', '$5.00', '$0.00', '$5.00', '1', '3'] });
    expect([r.grafica, r.encabezado.datosDesde]).toEqual([null, 'Datos registrados desde el 10 abr 2026; no incluye lo anterior.']);
    expect(primeras(anio(meses(3), '2026-02-01'))).toEqual(['Enero', 'Febrero', 'Marzo']);
    expect(primeras(anio(meses(3, { cortes: 1 }), '2026-03-01'))).toEqual(['Enero', 'Febrero', 'Marzo']);
    expect(primeras(imprimir(reporte({ datosDesde: null, filas: [fila('2026-12-01'), fila('2026-12-02')] })))).toEqual(['1 al 2']);
  });

  it('gráfica de Mes: todos los días del mes, apagados los que no tienen datos y los domingos con fondo', () => {
    const g = imprimir(reporte({ filas: [fila('2026-12-01', efectivo(500))] })).grafica;
    expect(g?.columnas).toHaveLength(31);
    expect(g?.columnas.filter((c) => c.conFondo).map((c) => c.etiqueta)).toEqual(['6', '13', '20', '27']);
    expect(g?.columnas.map((c) => c.apagada).slice(0, 2)).toEqual([false, true]);
    expect(imprimir(reporte({ resultados: { filas: [], totalesColumna: [0, 0], granTotal: 0 } })).grafica).toBeNull();
  });
});
