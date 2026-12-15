import type { FuenteMezcla } from '../../core/proyeccion';
import { type FilaSupuestos, supuestosDeCorrida } from './supuestos';

/** Variantes de los supuestos de la corrida (spec 014, R-8): las mismas frases del PDF y de `ProyeccionDto.supuestos`. */

function fila(o: { fuente?: FuenteMezcla; modalidad?: 'por_tag' | 'por_unidad'; origenes?: number; dia?: number } = {}): FilaSupuestos {
  return {
    mezcla: { fuente: o.fuente ?? 'ytd', ytd: {}, anioAnterior: {} },
    parametros: { errorDecimas: 100, diaInicioPeriodo: o.dia ?? 1, modalidad: o.modalidad ?? 'por_tag', origenes: o.origenes ?? 5, pGrupoDecimas: { al_corriente: 925, atraso: 410 } },
  };
}

describe('supuestosDeCorrida (spec 014, R-8)', () => {
  it('una privada por TAG: 6 frases, probabilidad por grupo, confianza en plural y el día de inicio', () => {
    expect(supuestosDeCorrida([fila({ dia: 15 })], false)).toEqual([
      'Solo residentes. Entran los TAGs al corriente o con 1 periodo de atraso al inicio de cada periodo; quedan fuera los sacados, cancelados, por activar, sin cobro, sin pagos y con 2 o más periodos de atraso. No se suponen altas ni bajas.',
      'X es lo que esa cohorte paga habitualmente (el patrón de sus últimos pagos por la tarifa vigente). Y es lo cobrado en caja en el periodo, sin IVA y neto de descuentos. Z es la parte de X de quienes aún no pagan en el periodo: no es X menos Y.',
      'Estimado = Y + lo probable de Z; el rango sale del error de los meses anteriores. Con adelantos o anualidades Y puede pasar de X, y con ello el estimado.',
      'Reparto de lo pendiente: 50 % por transferencia fijo y el otro 50 % según la mezcla por método del año a la fecha.',
      'Probabilidad de pago: 92.5 % al corriente y 41.0 % con 1 periodo de atraso. Confianza medida contra 5 periodos anteriores; baja en cada mes siguiente.',
      'Cada mes es el periodo de cobro que inicia el día 15.',
    ]);
  });

  it('"Todas": probabilidad por privada y periodo anclado al día de cada una, sin cifras de una sola privada', () => {
    const r = supuestosDeCorrida([fila({ dia: 15, origenes: 1 }), fila({ dia: 5 })], true);
    expect(r[4]).toBe('La probabilidad de pago y el error se miden en cada privada con sus propios pagos; la confianza total se pondera por X y baja en cada mes siguiente.');
    expect(r[5]).toBe('Cada mes es el periodo de cobro de cada privada, anclado a su día de inicio.');
    // "Todas" con una sola privada (las demás omitidas) se lee igual.
    expect(supuestosDeCorrida([fila({ dia: 15 })], true).slice(4)).toEqual(r.slice(4));
  });

  it.each([
    [[fila({ modalidad: 'por_tag' })], false, 'los TAGs'],
    [[fila({ modalidad: 'por_unidad' })], false, 'las casas'],
    [[fila({ modalidad: 'por_tag' }), fila({ modalidad: 'por_unidad' })], true, 'los TAGs (o casas, donde se cobra por casa)'],
    [[fila({ modalidad: 'por_unidad' })], true, 'los TAGs (o casas, donde se cobra por casa)'],
    [[fila(), fila()], true, 'los TAGs'],
  ])('quiénes entran: %#', (filas, varias, unidad) => {
    expect(supuestosDeCorrida(filas, varias)[0]).toMatch(new RegExp(`^Solo residentes\\. Entran ${unidad.replace(/[()]/g, '\\$&')} al corriente`));
  });

  it.each([
    [['ytd'], 'según la mezcla por método del año a la fecha'],
    [['anio_anterior'], 'según la mezcla por método del año anterior (aún no hay cobros este año)'],
    [['sin_historial'], 'como "sin método asignado" (aún no hay cobros con qué medir la mezcla)'],
    [['ytd', 'ytd'], 'según la mezcla por método del año a la fecha'],
    [['ytd', 'sin_historial'], 'según la mezcla de cada privada'],
  ] as [FuenteMezcla[], string][])('reparto según el conjunto de fuentes %j', (fuentes, texto) => {
    expect(supuestosDeCorrida(fuentes.map((fuente) => fila({ fuente })), fuentes.length > 1)[3]).toBe(`Reparto de lo pendiente: 50 % por transferencia fijo y el otro 50 % ${texto}.`);
  });

  it.each([
    [1, 'contra 1 periodo anterior (con menos de 3 se supone un error del 50 %);'],
    [2, 'contra 2 periodos anteriores (con menos de 3 se supone un error del 50 %);'],
    [3, 'contra 3 periodos anteriores;'],
    [0, 'contra 0 periodos anteriores (con menos de 3 se supone un error del 50 %);'],
  ])('confianza con %i origenes: singular, plural y aviso con menos de 3', (origenes, texto) => {
    expect(supuestosDeCorrida([fila({ origenes })], false)[4]).toContain(`Confianza medida ${texto} baja en cada mes siguiente.`);
  });

  it('sin privadas no hay supuestos que armar', () => {
    expect(() => supuestosDeCorrida([], false)).toThrow(RangeError);
  });
});
