import type { FuenteMezcla } from '../../core/proyeccion';
import type { MetodoCaja } from '../../core/tipos';
import { type FilaSupuestos, supuestosDeCorrida, supuestosDeResultado } from './supuestos';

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

  describe('anualidad en línea (spec 025, T-4, modelo 3)', () => {
    const v3 = (o: { modalidad?: 'por_tag' | 'por_unidad'; amc?: number; enLinea?: number; total?: number } = {}): FilaSupuestos => {
      const base = fila({ modalidad: o.modalidad });
      const enLinea = o.enLinea ?? 1;
      const total = o.total ?? 4;
      return {
        ...base,
        parametros: { ...base.parametros, modelo: 3, anualidadMesesCobrados: o.amc ?? 11, pAnualEnLineaDecimas: total === 0 ? 0 : Math.round((1000 * enLinea) / total), anualidades: { enLinea, total } },
      };
    };

    it('una privada por TAG: el séptimo supuesto da la proporción en línea y de dónde sale', () => {
      const r = supuestosDeCorrida([v3()], false);
      expect(r).toHaveLength(7);
      expect(r.slice(2, 6)).toEqual(supuestosDeCorrida([fila()], false).slice(2));
      expect(r[1]).toBe(
        'X es lo que esa cohorte paga habitualmente (el patrón de sus últimos pagos por la tarifa vigente). Y es lo cobrado en caja y en línea en el periodo, sin IVA, sin el cargo por servicio y neto de descuentos. Z es la parte de X de quienes aún no pagan en el periodo: no es X menos Y.',
      );
      expect(r[6]).toBe('Anualidad: en caja vale 11 meses y en línea siempre 12, sin promo. Se supone que el 25.0 % se paga en línea (1 de 4 en los últimos 12 periodos).');
      expect(supuestosDeCorrida([v3({ amc: 12, enLinea: 3, total: 3 })], false)[6]).toBe(
        'Anualidad: en caja vale 12 meses y en línea siempre 12, sin promo. Se supone que el 100.0 % se paga en línea (3 de 3 en los últimos 12 periodos).',
      );
    });

    it('sin anualidades en la ventana, p = 0 y lo dice', () => {
      expect(supuestosDeCorrida([v3({ enLinea: 0, total: 0 })], false)[6]).toBe(
        'Anualidad: en caja vale 11 meses y en línea siempre 12, sin promo. No hubo anualidades en los últimos 12 periodos: se suponen todas en caja.',
      );
    });

    it('"Todas": sin cifras de una sola privada; basta una por TAG del modelo 3', () => {
      const r = supuestosDeCorrida([v3({ modalidad: 'por_unidad' }), v3()], true);
      expect(r[6]).toBe('Anualidad: en línea vale siempre 12 meses, sin promo; la parte que se paga en línea se mide en cada privada con sus anualidades de los últimos 12 periodos.');
    });

    it('"Todas" con una corrida del modelo 2 de por medio conserva el texto viejo de Y', () => {
      expect(supuestosDeCorrida([v3(), fila()], true)[1]).toBe(supuestosDeCorrida([fila()], false)[1]);
      expect(supuestosDeCorrida([v3(), v3()], true)[1]).toBe(supuestosDeCorrida([v3()], false)[1]);
    });

    it('por casa no hay anualidad, y una corrida del modelo 2 (sin pAnualEnLinea) se reimprime con sus 6 supuestos de entonces', () => {
      expect(supuestosDeCorrida([v3({ modalidad: 'por_unidad' })], false)).toHaveLength(6);
      expect(supuestosDeCorrida([v3({ modalidad: 'por_unidad' }), fila()], true)).toHaveLength(6);
      expect(supuestosDeCorrida([fila()], false)).toHaveLength(6);
    });
  });

  describe('anualidad por método (SCRUM-62, modelo 4)', () => {
    const v4 = (o: { regalo?: MetodoCaja[]; sinPromo?: number; total?: number; modalidad?: 'por_tag' | 'por_unidad' } = {}): FilaSupuestos => {
      const base = fila({ modalidad: o.modalidad });
      const sinPromo = o.sinPromo ?? 1;
      const total = o.total ?? 4;
      return {
        ...base,
        parametros: {
          ...base.parametros, modelo: 4, anualidadMesesCobrados: 11, metodosMesRegalo: o.regalo ?? ['efectivo', 'transferencia'], pAnualEnLineaDecimas: 0,
          pAnualSinPromoDecimas: total === 0 ? 0 : Math.round((1000 * sinPromo) / total), anualidades: { enLinea: 0, sinPromo, total },
        },
      };
    };

    it.each([
      [v4(), 'Anualidad: por el mes de regalo vale 11 meses con efectivo o transferencia y 12 con tarjeta o en línea. Se supone que el 25.0 % paga 12 (1 de 4 en los últimos 12 periodos).'],
      [v4({ regalo: ['efectivo', 'tarjeta', 'transferencia'], sinPromo: 0 }), 'Anualidad: por el mes de regalo vale 11 meses con efectivo, tarjeta o transferencia y 12 en línea. Se supone que el 0.0 % paga 12 (0 de 4 en los últimos 12 periodos).'],
      [v4({ sinPromo: 0, total: 0 }), 'Anualidad: por el mes de regalo vale 11 meses con efectivo o transferencia y 12 con tarjeta o en línea. No hubo anualidades en los últimos 12 periodos: se supone que todas llevan el mes de regalo.'],
      [v4({ regalo: [], sinPromo: 4 }), 'Anualidad: vale 12 meses con cualquier método; el mes de regalo no está vigente.'],
    ])('una privada: %#', (f, texto) => {
      expect(supuestosDeCorrida([f], false).slice(6)).toEqual([texto]);
    });

    it('"Todas": sin cifras de una sola privada; por casa no hay anualidad', () => {
      expect(supuestosDeCorrida([v4({ modalidad: 'por_unidad' }), v4()], true)[6]).toBe(
        'Anualidad: vale 11 meses si se paga con un método que acepta el mes de regalo vigente y 12 si no; cuántas pagan 12 se mide en cada privada con sus anualidades de los últimos 12 periodos.',
      );
      expect(supuestosDeCorrida([v4({ modalidad: 'por_unidad' })], false)).toHaveLength(6);
    });
  });

  it('sin privadas no hay supuestos que armar', () => {
    expect(() => supuestosDeCorrida([], false)).toThrow(RangeError);
  });
});

describe('supuestosDeResultado (respuesta de correr(), regla "varias" del PDF)', () => {
  const SINGULAR = 'Cada mes es el periodo de cobro que inicia el día 15.';
  const VARIAS = 'Cada mes es el periodo de cobro de cada privada, anclado a su día de inicio.';
  const OMITIDA = { privadaId: 'p-sur', nombre: 'Demo Sur', motivo: 'SIN_TARIFA' };

  it('una privada sola: las 6 frases en singular, las mismas que supuestosDeCorrida', () => {
    const r = supuestosDeResultado([[fila({ dia: 15 }), fila({ dia: 15 })]], []);
    expect(r).toEqual(supuestosDeCorrida([fila({ dia: 15 })], false));
    expect(r).toHaveLength(6);
    expect(r[5]).toBe(SINGULAR);
  });

  it('DV-7: "Todas" con una privada y una omitida se lee como "varias", igual que su PDF', () => {
    const r = supuestosDeResultado([[fila({ dia: 15 })]], [OMITIDA]);
    expect(r).toEqual(supuestosDeCorrida([fila({ dia: 15 })], true));
    expect(r[5]).toBe(VARIAS);
  });

  it('dos privadas sin omitidas: "varias", con la primera fila de cada una', () => {
    const r = supuestosDeResultado([[fila({ modalidad: 'por_unidad' })], [fila({ fuente: 'sin_historial' })]], []);
    expect(r[3]).toBe('Reparto de lo pendiente: 50 % por transferencia fijo y el otro 50 % según la mezcla de cada privada.');
    expect(r[5]).toBe(VARIAS);
  });

  it('sin privadas calculadas: [] (sin RangeError)', () => {
    expect(supuestosDeResultado([], [])).toEqual([]);
    expect(supuestosDeResultado([], [OMITIDA])).toEqual([]);
  });
});
