import { estadoCobranza } from './estado-cobranza';
import { type Mes, rangoMeses, sumarMeses } from './meses';
import { METODOS_CAJA } from './metodos-pago';
import {
  celdasMatriz,
  clasificarCohorte,
  columnasMatriz,
  type EntradaProyeccion,
  etiquetaConfianza,
  type FilaProyeccion,
  type PagoPeriodo,
  proyectar,
  repartoPorMetodo,
  type ResultadoProyeccion,
  servicioNeto,
  type TicketIngreso,
  totalDePrivadas,
} from './proyeccion';

/*
 * Spec 014, T-1a. Los números esperados salen del oráculo: el port Python del VBA `Module4` (model.py del T-0) con las
 * desviaciones de la SPEC (D-1 estado exacto al origen, D-4 winsorización, Q2 p inicial, Q3 e_1, D-6 exposición al
 * origen). Ese oráculo reproduce a model.py al decimal en X, Z, probable y WAPE cuando las desviaciones no aplican. Desde la spec 024
 * la anualidad vale amc tarifas sin la proporción de tarjeta: los números salen del mismo oráculo con `pTarjeta = 0`. Desde la 025 (T-4)
 * el `pTarjeta` del oráculo es pAnualEnLinea: la fórmula es la misma, amc + (12 − amc)·p.
 * Cohortes sintéticas, sin datos del Excel. M = 2026-12, D = 10, corrida el 2026-12-15 (D + 5) y tarifa de $500.00.
 */

const M = '2026-12';
const TARIFA = 50_000;
const MEZCLA_30_50_20 = { ytd: { transferencia: 30_000, efectivo: 50_000, tarjeta: 20_000 }, anioAnterior: {} };

const mensual = (desde: Mes, hasta: Mes, excepto: Mes[] = []): PagoServicio[] =>
  rangoMeses(desde, Number(hasta.slice(0, 4)) * 12 + Number(hasta.slice(5)) - (Number(desde.slice(0, 4)) * 12 + Number(desde.slice(5))) + 1)
    .filter((m) => !excepto.includes(m))
    .map((periodo) => ({ periodo, meses: 1 }));
/** Pago de la serie TAG × periodo de un fixture (spec 015: sin importes ni método). */
interface PagoServicio {
  periodo: Mes;
  meses: number;
  origen?: PagoPeriodo['origen'];
}
type FilaConPagos = FilaProyeccion & { pagos: PagoServicio[] };
const fila = (id: string, pagadoInicio: Mes | null, pagos: PagoServicio[], extra: Partial<FilaProyeccion> = {}): FilaConPagos => ({
  id,
  pagadoInicio,
  estadoAdmin: 'activo',
  sinCobro: false,
  pagos,
  ...extra,
});
/** Separa las filas de la serie `pagosPorPeriodo` como la entrega la spec 015. */
const entrada = (filas: FilaConPagos[], extra: Partial<EntradaProyeccion> = {}): EntradaProyeccion => ({
  fechaCorrida: '2026-12-15',
  diaInicio: 10,
  modalidad: 'por_tag',
  tarifaMensual: TARIFA,
  metodosMesRegalo: METODOS_CAJA,
  anualidades: {},
  filas: filas.map(({ pagos: _, ...f }) => f),
  historial: {
    arranque: null,
    pagos: filas.flatMap((f) => f.pagos.map((x) => ({ tagId: f.id, mes: x.periodo, meses: x.meses, origen: x.origen ?? 'ticket' }))),
  },
  yCentavos: 0,
  mezcla: MEZCLA_30_50_20,
  ...extra,
});
const p = (periodo: Mes, meses: number): PagoServicio => ({ periodo, meses });

/** D-17: pagado hasta M−1, hoy D + 5 y sin pago en la ventana. */
const A = fila('A-mensual', '2026-11', mensual('2025-06', '2026-11'));
/** Paga mes a mes, pero en M paga 3 de golpe (Z ≠ X − Y). */
const B = fila('B-mensual-paga-3', '2026-11', [...mensual('2025-06', '2026-11'), p('2026-12', 3)]);
const C = fila('C-anual', '2026-11', [p('2024-12', 12), p('2025-12', 12)]);
const D = fila('D-trimestral', '2026-11', [p('2025-12', 3), p('2026-03', 3), p('2026-06', 3), p('2026-09', 3), p('2026-12', 3)]);
const E = fila('E-atraso', '2026-10', mensual('2025-06', '2026-11', ['2026-02']));
/** Atípico: 30 meses de golpe (> 24), entra al patrón winsorizado a 12 (D-4). */
const F = fila('F-atipico', '2026-11', [p('2024-06', 30)]);
const G = fila('G-sin-historial', '2026-11', []);
const EXCLUIDOS = [
  fila('X-sacado-migrado', '2026-11', [], { estadoAdmin: 'cancelado' }), // spec 017: los sacados ya son cancelados
  fila('X-cancelado', '2026-11', [], { estadoAdmin: 'cancelado' }),
  fila('X-pendiente', '2026-11', [], { estadoAdmin: 'pendiente_activar' }),
  fila('X-sin-cobro', '2026-11', [], { sinCobro: true }),
  fila('X-sin-pago', null, []),
  fila('X-atraso-2', '2026-09', mensual('2025-06', '2026-09')),
];
/** Y en caja de M: B pagó 3 meses y D 3 meses (D-2). */
const Y_MAIN = 6 * TARIFA;

const valores = (r: ResultadoProyeccion) =>
  r.meses.map((m) => [m.xCentavos, m.zCentavos, m.probableCentavos, m.rangoMinCentavos - (m.yCentavos ?? 0), m.rangoMaxCentavos - (m.yCentavos ?? 0), m.errorDecimas, m.confianzaDecimas]);

describe('proyección de ingresos (spec 014, T-1a)', () => {
  describe('oráculo (Module4 + desviaciones)', () => {
    const r = proyectar(entrada([A, B, C, D, E, F, G, ...EXCLUIDOS], { yCentavos: Y_MAIN }));

    it('X, Z, probable, rango, error y confianza por horizonte coinciden con el oráculo', () => {
      expect(r.mes).toBe(M);
      // SCRUM-62: la anualidad mezcla la parte sin mes de regalo (12) ⇒ modelo 4; sin anualidades en la muestra da lo mismo que el 2.
      expect(r.version).toBe(4);
      expect(r.meses.map((m) => m.mes)).toEqual(['2026-12', '2027-01', '2027-02']);
      expect(valores(r)).toEqual([
        [1_450_000, 1_250_000, 1_242_941, 1_200_951, 1_250_000, 34, 541],
        [151_967, 151_967, 147_625, 140_572, 151_967, 48, 486],
        [150_003, 150_003, 145_665, 137_141, 150_003, 59, 437],
      ]);
      expect(r.parametros).toEqual({
        pGrupoDecimas: { al_corriente: 998, atraso: 900 },
        wapeDecimas: [34, 43, 43],
        origenes: 12,
        avanceDecimas: 161,
        exposicionDecimas: 440,
        arranque: null,
        anualidadMesesCobrados: 11,
        metodosMesRegalo: ['efectivo', 'tarjeta', 'transferencia'],
        pAnualEnLineaDecimas: 0,
        pAnualSinPromoDecimas: 0,
        anualidades: { enLinea: 0, sinPromo: 0, total: 0 },
      });
    });

    it('conteos: proporciones OK/atraso y outliers, y excluidos informados aparte (D-10, Q1)', () => {
      expect(r.conteos).toEqual({
        alCorriente: 6,
        atraso: 1,
        outliers: 1,
        porcentajeAlCorrienteDecimas: 857,
        porcentajeAtrasoDecimas: 143,
        porcentajeOutliersDecimas: 143,
        excluidos: { sacado: 0, cancelado: 2, pendiente_activar: 1, sin_cobro: 1, sin_pago: 1, atraso_2_o_mas: 1, suspendido: 0 },
      });
    });

    it('Changed-path Z ≠ X − Y: quien paga de más en M no vuelve negativo ni distorsiona Z (D-3)', () => {
      const m = r.meses[0];
      expect(m.yCentavos).toBe(Y_MAIN);
      expect(m.xCentavos - Y_MAIN).toBe(1_150_000);
      expect(m.zCentavos).toBe(1_250_000);
      // Z = X menos el importe habitual de B (1 mes) y D (3 meses), no lo que pagaron.
      expect(m.xCentavos - m.zCentavos).toBe(4 * TARIFA);
    });

    it('estimado = Y + probable en M; en M+1 y M+2 Y es "—" (D-2, D-16)', () => {
      expect(r.meses[0].estimadoCentavos).toBe(Y_MAIN + 1_242_941);
      expect(r.meses[0].rangoMinCentavos).toBe(Y_MAIN + 1_200_951);
      expect(r.meses.slice(1).map((m) => [m.yCentavos, m.estimadoCentavos])).toEqual([
        [null, 147_625],
        [null, 145_665],
      ]);
    });

    it('D-21: el estimado NO se topa en X; el invariante es probable ≤ Z ≤ X y rango_max − Y ≤ Z', () => {
      const m = r.meses[0];
      expect(m.estimadoCentavos).toBe(1_542_941);
      expect(m.estimadoCentavos).toBeGreaterThan(m.xCentavos);
      expect(m.xCentavos).toBe(1_450_000);
      expect(m.rangoMaxCentavos - Y_MAIN).toBeLessThanOrEqual(m.zCentavos);
    });

    it('confianza baja estricto: conf(M+2) < conf(M+1) < conf(M) (D-6, AC-5)', () => {
      const [m, m1, m2] = r.meses.map((x) => x.confianzaDecimas);
      expect(m1).toBeLessThan(m);
      expect(m2).toBeLessThan(m1);
      expect(r.meses.map((x) => x.etiqueta)).toEqual(['media', 'media', 'media']);
    });

    it('Z ≤ X y probable ≤ Z en cada horizonte', () => {
      for (const m of r.meses) {
        expect(m.zCentavos).toBeLessThanOrEqual(m.xCentavos);
        expect(m.probableCentavos).toBeLessThanOrEqual(m.zCentavos);
      }
    });

    it('reparto de Z: 50 % transferencia + 50 % según YTD (R-5: 30/50/20 → 65/25/10), suma exacta', () => {
      expect(r.mezcla).toEqual({
        fuente: 'ytd',
        porcentajes: [
          { metodo: 'efectivo', porcentajeDecimas: 250 },
          { metodo: 'tarjeta', porcentajeDecimas: 100 },
          { metodo: 'transferencia', porcentajeDecimas: 650 },
          { metodo: 'sin_metodo', porcentajeDecimas: 0 },
        ],
      });
      expect(r.meses[0].reparto.map((s) => s.centavos)).toEqual([312_500, 125_000, 812_500, 0]);
      for (const m of r.meses) expect(m.reparto.reduce((s, x) => s + x.centavos, 0)).toBe(m.zCentavos);
    });
  });

  it('confianza baja estricto por el tope 0.9 (D-6, AC-5): con backtest perfecto la confianza solo baja por el tope (sin él quedaría 1000/1000/1000)', () => {
    // 10 TAGs mes a mes desde 2024-01: WAPE ≈ 0, exposición 0 y calidad 1 ⇒ score_h redondea a 1000 en los 3 horizontes.
    // Oráculo con el tope: 1000/900/810; sin el tope: 1000/1000/1000. Este test muere si se quita conf_h ≤ 0.9·conf_{h−1}.
    const perfectos = Array.from({ length: 10 }, (_, i) => fila(`P${i}`, '2026-11', mensual('2024-01', '2026-11')));
    const r = proyectar(entrada(perfectos));
    expect(r.parametros.wapeDecimas).toEqual([0, 0, 0]);
    expect(r.meses.map((m) => [m.errorDecimas, m.confianzaDecimas, m.etiqueta])).toEqual([
      [0, 1000, 'alta'],
      [0, 900, 'alta'],
      [0, 810, 'alta'],
    ]);
  });

  it('Changed-path D-17: pagado hasta M−1, hoy = D + 5, sin pago → entra en X y en Z (con estado de hoy quedaría fuera)', () => {
    // El camino viejo (estado_cobranza evaluado hoy) lo marca MOROSO y lo dejaría fuera de la cohorte.
    expect(estadoCobranza({ pagadoHasta: '2026-11', sinCobro: false, hoy: '2026-12-15', mesesGracia: 1, diasAviso: 7, diaInicio: 10, diasParaPagar: 0, calendario: null })).toBe('MOROSO');
    expect(clasificarCohorte(A, M)).toBe('al_corriente');
    const [m] = proyectar(entrada([A])).meses;
    expect(m.xCentavos).toBe(TARIFA);
    expect(m.zCentavos).toBe(TARIFA);
    expect(m.probableCentavos).toBeGreaterThan(0);
  });

  it('cohorte = estado_cobranza de 6 argumentos al inicio de M: OK/AVISAR al corriente, MOROSO de 1 periodo = atraso (Q1)', () => {
    const alInicio = (pagadoHasta: Mes) => estadoCobranza({ pagadoHasta, sinCobro: false, hoy: '2026-12-10', mesesGracia: 3, diasAviso: 7, diaInicio: 10, diasParaPagar: 0, calendario: null });
    const casos: [Mes, string, string][] = [
      ['2027-03', 'OK', 'al_corriente'],
      ['2026-11', 'AVISAR', 'al_corriente'],
      ['2026-10', 'MOROSO', 'atraso'],
      ['2026-09', 'MOROSO', 'atraso_2_o_mas'],
    ];
    for (const [pagado, estado, grupo] of casos) {
      expect(alInicio(pagado)).toBe(estado);
      expect(clasificarCohorte(fila('t', pagado, []), M)).toBe(grupo);
    }
  });

  it('spec 019: un suspendido sale de la cohorte como `suspendido` (cancelado y pendiente siguen ganando), aunque esté al corriente', () => {
    const suspendido = { ...fila('S', '2027-03', []), suspendido: true };
    expect(clasificarCohorte(suspendido, M)).toBe('suspendido');
    expect(clasificarCohorte({ ...suspendido, estadoAdmin: 'cancelado' }, M)).toBe('cancelado');
    expect(clasificarCohorte({ ...fila('S', '2027-03', []), suspendido: false }, M)).toBe('al_corriente');
    const r = proyectar(entrada([suspendido, fila('A', '2026-11', [p('2026-10', 1)])]));
    expect(r.conteos.excluidos.suspendido).toBe(1);
    expect(r.conteos.alCorriente).toBe(1);
  });

  it('historial corto: menos de 3 orígenes ⇒ e_1 = 0.5 y error e_1·√h (Q3); p inicial por grupo (Q2)', () => {
    const r = proyectar(
      entrada([fila('K1', '2026-11', [p('2026-10', 1), p('2026-11', 1)]), fila('K2', '2026-10', [p('2026-10', 1)])]),
    );
    expect(valores(r)).toEqual([
      [100_000, 100_000, 73_517, 36_758, 100_000, 500, 500],
      [100_000, 100_000, 75_778, 22_195, 100_000, 707, 293],
      [100_000, 100_000, 75_778, 10_152, 100_000, 866, 134],
    ]);
    expect(r.parametros.origenes).toBe(1);
    expect(r.parametros.wapeDecimas).toEqual([910, null, null]);
    expect(r.parametros.pGrupoDecimas).toEqual({ al_corriente: 980, atraso: 567 });
  });

  it('sin historial alguno: patrón de 1 mes y p inicial 0.94 / 0.70 (Q2, D-4)', () => {
    const r = proyectar(entrada([G, fila('G2', '2026-10', [])], { fechaCorrida: '2026-12-10' }));
    expect(r.parametros.pGrupoDecimas).toEqual({ al_corriente: 940, atraso: 700 });
    expect(r.parametros).toMatchObject({ origenes: 0, wapeDecimas: [null, null, null], avanceDecimas: 0 });
    // Avance 0 (día D): probable = Σ tarifa · p sin ajuste.
    expect(r.meses[0]).toMatchObject({ xCentavos: 2 * TARIFA, zCentavos: 2 * TARIFA, probableCentavos: 82_000 });
  });

  it('por_unidad: 12 meses valen 12 cuotas, sin anualidad (D-8); en por_tag la anualidad vale amc (spec 024)', () => {
    const casas = [fila('U1', '2026-11', [p('2024-12', 12), p('2025-12', 12)]), fila('U2', '2026-11', mensual('2025-06', '2026-11'))];
    const r = proyectar(entrada(casas, { modalidad: 'por_unidad' }));
    expect(valores(r)).toEqual([
      [650_000, 650_000, 648_448, 647_072, 649_824, 2, 998],
      [51_532, 51_532, 51_513, 51_286, 51_532, 4, 898],
      [50_003, 50_003, 49_987, 49_803, 50_003, 4, 808],
    ]);
    // Misma cohorte por TAG: la anualidad vale amc = 11 tarifas (U2, mes a mes, vale 1). Antes de la 024 valía 11 + 1 · 0.1 (pTarjeta)
    // = 11.1 aunque la mezcla tuviera tarjeta: el discriminante es que con tarjeta en la mezcla siga valiendo 11 y con 12, 12.
    expect(proyectar(entrada(casas)).meses[0].xCentavos).toBe(12 * TARIFA);
    expect(proyectar(entrada(casas, { mezcla: { ytd: { tarjeta: 100_000 }, anioAnterior: {} } })).meses[0].xCentavos).toBe(12 * TARIFA);
    expect(proyectar(entrada(casas, { metodosMesRegalo: [] })).meses[0].xCentavos).toBe(13 * TARIFA);
  });

  it('el avance del periodo baja la probabilidad de lo que falta por cobrar en M (D-5)', () => {
    const dia = (f: string) => proyectar(entrada([A, C, E], { fechaCorrida: f })).meses[0].probableCentavos;
    expect(dia('2026-12-10')).toBeGreaterThan(dia('2026-12-15'));
    expect(dia('2026-12-15')).toBeGreaterThan(dia('2027-01-09'));
    expect(proyectar(entrada([A], { fechaCorrida: '2027-01-09' })).parametros.avanceDecimas).toBe(968);
  });

  it('cohorte vacía: todo en cero, confianza 0 y sin división entre cero', () => {
    for (const filas of [[], EXCLUIDOS]) {
      const r = proyectar(entrada(filas, { mezcla: { ytd: {}, anioAnterior: {} } }));
      for (const m of r.meses) {
        expect([m.xCentavos, m.zCentavos, m.probableCentavos, m.estimadoCentavos, m.rangoMinCentavos, m.rangoMaxCentavos, m.confianzaDecimas]).toEqual([0, 0, 0, 0, 0, 0, 0]);
        expect(m.etiqueta).toBe('baja');
        expect(m.reparto.every((s) => s.centavos === 0)).toBe(true);
      }
      expect(r.conteos).toMatchObject({ alCorriente: 0, atraso: 0, outliers: 0, porcentajeAlCorrienteDecimas: 0, porcentajeOutliersDecimas: 0 });
      expect(r.parametros).toMatchObject({ exposicionDecimas: 0 });
    }
  });

  it('backtest sin cobro real en los objetivos ⇒ WAPE = 100 % (Excel)', () => {
    // Prepagó 24 meses: en ningún objetivo del backtest hay pagos.
    const r = proyectar(entrada([fila('P24', '2026-12', [p('2025-01', 24)])]));
    expect(r.parametros.wapeDecimas).toEqual([1000, 1000, 1000]);
    expect(r.meses[0]).toMatchObject({ xCentavos: 0, zCentavos: 0, confianzaDecimas: 0 });
  });

  it('arrastre anterior a 2022 (36 y 60 meses en la primera columna importada): cubre los meses reales y el patrón lo winsoriza a 12 (D-4)', () => {
    // H60 cubre mar-2022..feb-2027: nada vence en M..M+2 aunque su patrón sea 12. H36 cubre dic-2023..nov-2026 y vence en M
    // con patrón winsorizado a 12 = anualidad (amc = 11 tarifas, spec 024); sin winsorizar valdría 36 tarifas (el VBA lo
    // descartaba y valdría 1). Oráculo (pTarjeta = 0 desde la 024): X = Z = 550,000, probable 511,103; la exposición atípica es
    // 100 % ⇒ confianza 0.
    const H60 = fila('H60', '2027-02', [{ periodo: '2022-03', meses: 60, origen: 'importado' }]);
    const H36 = fila('H36', '2026-11', [{ periodo: '2023-12', meses: 36, origen: 'importado' }]);
    const r = proyectar(entrada([H60, H36], { historial: { arranque: '2025-01', pagos: entrada([H60, H36]).historial.pagos } }));
    expect(r.meses.map((m) => [m.xCentavos, m.zCentavos, m.probableCentavos, m.confianzaDecimas])).toEqual([
      [550_000, 550_000, 511_103, 0],
      [38_897, 38_897, 36_563, 0],
      [2_334, 2_334, 2_194, 0],
    ]);
    expect(r.conteos.outliers).toBe(2);
    expect(r.parametros).toMatchObject({ exposicionDecimas: 1000, arranque: '2025-01' });
  });

  it('atípico "alguna vez" (D-25): un pago de 30 meses seguido de 17 mensuales sigue marcando al TAG aunque ya no esté en los últimos 6', () => {
    // SCRUM-36: el marcador sale del prefijo `atipicoAntes`, no de la ventana del patrón; con solo los últimos 6 pagos
    // quedaría outliers = 0 y exposición 0. ATI cubre ene-2023..jun-2025 con el atípico y luego paga mes a mes hasta M−1.
    const ATI = fila('ATI-viejo', '2026-11', [p('2023-01', 30), ...mensual('2025-07', '2026-11')]);
    const r = proyectar(entrada([A, ATI]));
    expect(r.conteos.outliers).toBe(1);
    expect(r.parametros.exposicionDecimas).toBeGreaterThan(0);
    // A y ATI deben lo mismo en M (1 tarifa cada uno, patrón mensual): la mitad de Z es de un atípico.
    expect(r.parametros.exposicionDecimas).toBe(500);
  });

  it('patrón de los últimos 6 pagos con pesos 1..6 (D-4): el 6.º pago hacia atrás todavía cuenta', () => {
    // Un trimestre seguido de 5 mensuales: con 6 pagos el importe es (3·1 + 1·(2+3+4+5+6)) / 21 = 23/21 tarifas; con solo 5
    // pagos (mutante PAGOS_PATRON = 5) sería 1 tarifa exacta y X(M) = 50,000.
    const SEIS = fila('seis-pagos', '2026-11', [p('2026-04', 3), ...mensual('2026-07', '2026-11')]);
    const r = proyectar(entrada([SEIS]));
    expect(r.meses[0].xCentavos).toBe(Math.round((23 / 21) * TARIFA));
  });

  /*
   * Orden de las sumas (SCRUM-36): el `Acumulador` conserva el orden de inserción y de suma del VBA. Reordenarlo (probVence al
   * revés, los 3 escenarios de `asignar` invertidos, estados en orden descendente o el resto de `avanzar` al final) solo mueve
   * el último bit de los flotantes: con el volumen de perf (15,000 TAGs) y 20,000 cohortes aleatorias, tarifas de 1 a 7 centavos
   * incluidas, la salida queda idéntica. El core solo expone centavos y décimas redondeados, así que esos mutantes son
   * equivalentes tras el redondeo y ningún test unitario los distingue; el orden se conserva para no depender de eso.
   */

  it('id repetido en filas ⇒ RangeError (la regla de la primera fila es de la importación 015, no del core)', () => {
    expect(() => proyectar(entrada([fila('dup', '2026-11', []), fila('dup', '2026-08', [])]))).toThrow('fila repetida: dup');
  });

  it('la serie de TAGs fuera de la cohorte se ignora; arranque inválido se rechaza', () => {
    const conAjeno = entrada([A]);
    const ajeno = { ...conAjeno, historial: { arranque: null, pagos: [...conAjeno.historial.pagos, { tagId: 'otro', mes: '2026-12', meses: 5, origen: 'ticket' as const }] } };
    expect(proyectar(ajeno).meses).toEqual(proyectar(conAjeno).meses);
    expect(() => proyectar({ ...conAjeno, historial: { arranque: '2025-13', pagos: [] } })).toThrow(RangeError);
  });

  it('pagos repetidos en el mismo periodo se suman', () => {
    const doble = fila('dup', '2026-11', [p('2026-12', 1), p('2026-12', 2)]);
    const r = proyectar(entrada([doble]));
    // Sin historial previo, el pago de M define el patrón (Excel); cubre M..M+2, así que nada vence en M+1 ni M+2.
    expect(r.meses[0]).toMatchObject({ xCentavos: 3 * TARIFA, zCentavos: 0 });
    expect(r.meses.slice(1).map((m) => m.xCentavos)).toEqual([0, 0]);
  });

  describe('anualidad en línea (spec 025, T-4, AC-A10): cuota(12) = amc + (12 − amc)·pAnualEnLinea', () => {
    // [X, Z, probable, error, confianza] por horizonte; los números salen del oráculo 014 con `pTarjeta` = p y amc = 11.
    const cifras = (r: ResultadoProyeccion) => r.meses.map((m) => [m.xCentavos, m.zCentavos, m.probableCentavos, m.errorDecimas, m.confianzaDecimas]);
    const COHORTE = [A, B, C, D, E, F, G, ...EXCLUIDOS];
    const correr = (anualidades: EntradaProyeccion['anualidades'], extra: Partial<EntradaProyeccion> = {}) =>
      proyectar(entrada(COHORTE, { yCentavos: Y_MAIN, anualidades, ...extra }));
    const MODELO_2 = [
      [1_450_000, 1_250_000, 1_242_941, 34, 541],
      [151_967, 151_967, 147_625, 48, 486],
      [150_003, 150_003, 145_665, 59, 437],
    ];

    it('p = 0 da lo mismo que el modelo 2, sin anualidades o con todas en caja', () => {
      for (const anualidades of [{}, { efectivo: 4, tarjeta: 1, transferencia: 2 }]) {
        const r = correr(anualidades);
        expect(cifras(r)).toEqual(MODELO_2);
        expect([r.version, r.parametros.pAnualEnLineaDecimas, r.parametros.anualidades]).toEqual([4, 0, { enLinea: 0, sinPromo: 0, total: 'efectivo' in anualidades ? 7 : 0 }]);
      }
    });

    it('p = 1: la anualidad vale 12 tarifas aunque la promo esté vigente (el pago en línea no lleva promo)', () => {
      const r = correr({ en_linea: 5 });
      expect(cifras(r)).toEqual([
        [1_550_000, 1_350_000, 1_342_763, 33, 537],
        [152_145, 152_145, 147_803, 47, 483],
        [150_004, 150_004, 145_665, 58, 434],
      ]);
      expect(r.parametros.pAnualEnLineaDecimas).toBe(1000);
      // Una sola anualidad de 12 y un mensual: con p = 1, 12 + 1 tarifas (con p = 0 serían 11 + 1).
      const dos = [fila('U1', '2026-11', [p('2024-12', 12), p('2025-12', 12)]), fila('U2', '2026-11', mensual('2025-06', '2026-11'))];
      expect(proyectar(entrada(dos, { anualidades: { en_linea: 3 } })).meses[0].xCentavos).toBe(13 * TARIFA);
      expect(proyectar(entrada(dos, { anualidades: { efectivo: 3 } })).meses[0].xCentavos).toBe(12 * TARIFA);
    });

    it('p = 1/4 (1 de 4 en línea): la mezcla 11 + 1 × 0.25 del oráculo', () => {
      const r = correr({ en_linea: 1, efectivo: 3 });
      expect(cifras(r)).toEqual([
        [1_475_000, 1_275_000, 1_267_897, 34, 540],
        [152_011, 152_011, 147_670, 48, 486],
        [150_003, 150_003, 145_665, 58, 437],
      ]);
      expect(r.parametros.pAnualEnLineaDecimas).toBe(250);
    });

    it('sin la promo (amc = 12) y en por_unidad, p no cambia nada', () => {
      const sinPromo = (anualidades: EntradaProyeccion['anualidades']) => cifras(correr(anualidades, { metodosMesRegalo: [] }));
      expect(sinPromo({ en_linea: 4 })).toEqual(sinPromo({}));
      const casas = (anualidades: EntradaProyeccion['anualidades']) => cifras(correr(anualidades, { modalidad: 'por_unidad' }));
      expect(casas({ en_linea: 4 })).toEqual(casas({}));
    });

    describe('métodos que el mes de regalo no acepta (SCRUM-62, modelo 4)', () => {
      const SIN_TARJETA = { metodosMesRegalo: ['efectivo', 'transferencia'] } as const;
      const MUESTRA = { efectivo: 2, transferencia: 1, tarjeta: 1 };

      it('la parte pagada con tarjeta cobra 12: 1 de 4 da las cifras del oráculo con p = 1/4', () => {
        const r = correr(MUESTRA, SIN_TARJETA);
        expect(cifras(r)).toEqual(cifras(correr({ en_linea: 1, efectivo: 3 })));
        expect(cifras(r)[0].slice(0, 2)).toEqual([1_475_000, 1_275_000]);
        expect(r.parametros).toMatchObject({
          anualidadMesesCobrados: 11, metodosMesRegalo: ['efectivo', 'transferencia'], pAnualEnLineaDecimas: 0, pAnualSinPromoDecimas: 250,
          anualidades: { enLinea: 0, sinPromo: 1, total: 4 },
        });
      });

      it('en línea se suma a los de caja que no la aceptan', () => {
        const { parametros } = correr({ efectivo: 2, tarjeta: 1, en_linea: 1 }, SIN_TARJETA);
        expect([parametros.pAnualEnLineaDecimas, parametros.pAnualSinPromoDecimas, parametros.anualidades]).toEqual([250, 500, { enLinea: 1, sinPromo: 2, total: 4 }]);
      });

      it('no depende del efectivo: si solo acepta tarjeta, la parte con tarjeta cobra 11 y el resto 12', () => {
        const r = correr(MUESTRA, { metodosMesRegalo: ['tarjeta'] });
        expect([r.parametros.anualidadMesesCobrados, r.parametros.pAnualSinPromoDecimas]).toEqual([11, 750]);
        expect(r.meses[0].xCentavos).toBe(1_525_000);
      });

      it('sin historial y con la promo vigente se suponen todas a 11, sin importar los métodos', () => {
        for (const metodosMesRegalo of [['efectivo', 'transferencia'], ['tarjeta']] as const) expect(cifras(correr({}, { metodosMesRegalo }))).toEqual(MODELO_2);
      });

      it('con la promo apagada vale 12 con cualquier muestra: las cifras de antes, de p = 1', () => {
        const antes = cifras(correr({ en_linea: 5 }));
        for (const muestra of [{}, MUESTRA, { efectivo: 9 }]) {
          const r = correr(muestra, { metodosMesRegalo: [] });
          expect(cifras(r)).toEqual(antes);
          expect(r.parametros.anualidadMesesCobrados).toBe(12);
        }
      });
    });
  });

  describe('reparto por método (R-5, Q4)', () => {
    const pct = (r: ReturnType<typeof repartoPorMetodo>) => r.segmentos.map((s) => [s.metodo, s.porcentajeDecimas, s.centavos]);

    it('ejemplo verificable: YTD 30/50/20 → 65/25/10', () => {
      expect(pct(repartoPorMetodo(100_000, MEZCLA_30_50_20))).toEqual([
        ['efectivo', 250, 25_000],
        ['tarjeta', 100, 10_000],
        ['transferencia', 650, 65_000],
        ['sin_metodo', 0, 0],
      ]);
    });

    it('spec 020 F2: en la mezcla, en_linea cuenta como tarjeta (el reparto no tiene segmento en_linea)', () => {
      // YTD 30/50/20 con la mitad de la tarjeta en línea: el mismo reparto que MEZCLA_30_50_20. Sin sumarlo, esos 10_000 caerían en la
      // transferencia (residuo) y la tarjeta bajaría a 50 décimas.
      const conEnLinea = { ytd: { transferencia: 30_000, efectivo: 50_000, tarjeta: 10_000, en_linea: 10_000 }, anioAnterior: {} };
      expect(pct(repartoPorMetodo(100_000, conEnLinea))).toEqual(pct(repartoPorMetodo(100_000, MEZCLA_30_50_20)));
    });

    it('sin YTD usa el año anterior; sin ninguno, 50 % transferencia y 50 % sin método', () => {
      const anterior = repartoPorMetodo(1_001, { ytd: { efectivo: 0 }, anioAnterior: { efectivo: 1, tarjeta: 1, transferencia: 1 } });
      expect(anterior.fuente).toBe('anio_anterior');
      expect(pct(anterior)).toEqual([
        ['efectivo', 167, 167],
        ['tarjeta', 167, 167],
        ['transferencia', 666, 667],
        ['sin_metodo', 0, 0],
      ]);
      const vacia = repartoPorMetodo(1_001, { ytd: {}, anioAnterior: {} });
      expect(vacia.fuente).toBe('sin_historial');
      expect(pct(vacia)).toEqual([
        ['efectivo', 0, 0],
        ['tarjeta', 0, 0],
        ['transferencia', 500, 501],
        ['sin_metodo', 500, 500],
      ]);
    });

    it('mezcla vacía en la proyección: anualidad sin tarjeta (amc) y Z mitad sin método', () => {
      const r = proyectar(entrada([C], { mezcla: { ytd: {}, anioAnterior: {} } }));
      expect(r.mezcla.fuente).toBe('sin_historial');
      expect(r.meses[0].xCentavos).toBe(11 * TARIFA);
      expect(r.meses[0].reparto.map((s) => s.centavos)).toEqual([0, 0, 275_000, 275_000]);
    });

    it('rechaza montos inválidos', () => {
      expect(() => repartoPorMetodo(-1, MEZCLA_30_50_20)).toThrow(RangeError);
      expect(() => repartoPorMetodo(1, { ytd: { efectivo: -5 }, anioAnterior: {} })).toThrow('efectivo debe ser un entero no negativo');
    });
  });

  it('etiquetas de confianza: alta ≥ 70, media 40-69.9, baja < 40 (Q3)', () => {
    expect([1000, 700, 699, 400, 399, 0].map(etiquetaConfianza)).toEqual(['alta', 'alta', 'media', 'media', 'baja', 'baja']);
  });

  it('valida la entrada', () => {
    const malas: Partial<EntradaProyeccion>[] = [
      { fechaCorrida: '2026-02-30' },
      { diaInicio: 0 },
      { diaInicio: 29 },
      { diaInicio: 1.5 },
      { tarifaMensual: -1 },
      { yCentavos: 0.5 },
      { anualidades: { en_linea: -1 } },
      { anualidades: { tarjeta: 1.5 } },
    ];
    for (const m of malas) expect(() => proyectar(entrada([A], m))).toThrow(RangeError);
    for (const meses of [0, 1.5, 1201]) expect(() => proyectar(entrada([fila('m', '2026-11', [p('2026-11', meses)])]))).toThrow('meses inválidos en m');
  });

  describe('invariantes sobre cohortes pseudoaleatorias', () => {
    // LCG determinista: historiales irregulares con atrasos ≥ 3 (escenarios 20/30/50), prepagos y atípicos.
    const cohorte = (semilla: number): FilaConPagos[] => {
      let s = semilla;
      const azar = () => (s = (s * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648;
      return Array.from({ length: 25 }, (_, i) => {
        const pagos: PagoServicio[] = [];
        for (const periodo of rangoMeses('2025-01', 24)) {
          const u = azar();
          if (u < 0.55) pagos.push(p(periodo, 1));
          else if (u < 0.62) pagos.push(p(periodo, 3));
          else if (u < 0.66) pagos.push(p(periodo, 12));
          else if (u < 0.67) pagos.push(p(periodo, 30));
        }
        return fila(`r${i}`, sumarMeses(M, -1 - Math.floor(azar() * 2.5) + (azar() < 0.15 ? 3 : 0)), pagos);
      });
    };

    it.each([1, 7, 42, 2026, 31337])('semilla %i: probable ≤ Z ≤ X, rango envuelve al estimado, reparto exacto, confianza no creciente', (semilla) => {
      const r = proyectar(entrada(cohorte(semilla), { yCentavos: 12_345 }));
      for (const m of r.meses) {
        expect(m.probableCentavos).toBeLessThanOrEqual(m.zCentavos);
        expect(m.zCentavos).toBeLessThanOrEqual(m.xCentavos);
        expect(m.rangoMinCentavos).toBeLessThanOrEqual(m.estimadoCentavos);
        expect(m.estimadoCentavos).toBeLessThanOrEqual(m.rangoMaxCentavos);
        expect(m.rangoMaxCentavos - (m.yCentavos ?? 0)).toBeLessThanOrEqual(m.zCentavos);
        expect(m.reparto.reduce((x, seg) => x + seg.centavos, 0)).toBe(m.zCentavos);
        for (const v of [m.xCentavos, m.zCentavos, m.probableCentavos, m.confianzaDecimas]) expect(Number.isSafeInteger(v)).toBe(true);
      }
      // Baja estricta mientras haya confianza; en 0 se queda en 0 (historiales erráticos: WAPE ≥ 100 %).
      const [c0, c1, c2] = r.meses.map((m) => m.confianzaDecimas);
      expect(c0).toBeGreaterThan(0);
      expect(c1).toBeLessThan(c0);
      if (c1 > 0) expect(c2).toBeLessThan(c1);
      else expect(c2).toBe(0);
    });
  });

  describe('integración T-1b: Y en caja, total de "Todas" y matriz', () => {
    const ticket = (extra: Partial<TicketIngreso> = {}): TicketIngreso => ({
      ajusteCentavos: 0,
      descuentoCentavos: 0,
      descuentoPorTag: null,
      renglones: [{ tipo: 'mensual', tagId: 'T1', importeCentavos: 27_000 }],
      ...extra,
    });

    it('Y = servicio sin IVA y neto de descuento; la anualidad y la cuota de la casa cuentan completas (D-2, Q7)', () => {
      expect(servicioNeto(ticket())).toBe(27_000);
      expect(servicioNeto(ticket({ renglones: [{ tipo: 'anual', tagId: 'T1', importeCentavos: 99_000 }, { tipo: 'cuota_unidad', tagId: null, importeCentavos: 20_000 }] }))).toBe(119_000);
      // Descuento del total sobre un solo renglón de servicio: cae entero en Y.
      expect(servicioNeto(ticket({ renglones: [{ tipo: 'mensual', tagId: 'T1', importeCentavos: 9_000 }], descuentoCentavos: 1_000 }))).toBe(8_000);
      // Con ajuste el descuento del total se reparte en proporción (9,000 de 10,000): 900 a Y.
      expect(servicioNeto(ticket({ renglones: [{ tipo: 'mensual', tagId: 'T1', importeCentavos: 9_000 }], ajusteCentavos: 1_000, descuentoCentavos: 1_000 }))).toBe(8_100);
      // Lo que pasa del subtotal se va a los extras (que no están aquí) y no baja Y de 0.
      expect(servicioNeto(ticket({ renglones: [{ tipo: 'mensual', tagId: 'T1', importeCentavos: 9_000 }], descuentoCentavos: 15_000 }))).toBe(0);
    });

    it('Y: el descuento por TAG cae en los renglones de ese TAG; el ciclo escolar no es servicio', () => {
      const renglones: TicketIngreso['renglones'] = [
        { tipo: 'mensual', tagId: 'T1', importeCentavos: 9_000 },
        { tipo: 'mensual', tagId: 'T2', importeCentavos: 9_000 },
        { tipo: 'ciclo', tagId: 'T3', importeCentavos: 20_000 },
      ];
      expect(servicioNeto(ticket({ renglones, descuentoCentavos: 1_500, descuentoPorTag: [{ tagId: 'T1', centavos: 1_000 }, { tagId: 'T3', centavos: 500 }] }))).toBe(17_000);
      // Del total: 1,500 sobre 38,000 de subtotal ⇒ a Y le tocan 1,500·18,000/38,000 = 711.
      expect(servicioNeto(ticket({ renglones, descuentoCentavos: 1_500 }))).toBe(18_000 - 711);
      // Un TAG del descuento sin renglones en el ticket no resta nada.
      expect(servicioNeto(ticket({ renglones, descuentoCentavos: 100, descuentoPorTag: [{ tagId: 'T9', centavos: 100 }] }))).toBe(18_000);
      expect(servicioNeto(ticket({ renglones: [{ tipo: 'ciclo', tagId: 'T3', importeCentavos: 20_000 }], descuentoCentavos: 500 }))).toBe(0);
      expect(() => servicioNeto(ticket({ descuentoCentavos: -1 }))).toThrow(RangeError);
      expect(() => servicioNeto(ticket({ descuentoPorTag: [{ tagId: 'T1', centavos: 1.5 }] }))).toThrow(RangeError);
    });

    it('"Todas" (D-9): suma por horizonte, confianza ponderada por X con baja estricta y reparto sumado', () => {
      const a = proyectar(entrada([A, B, C, D, E, F, G], { yCentavos: Y_MAIN }));
      const b = proyectar(entrada([A, E], { mezcla: { ytd: {}, anioAnterior: {} } }));
      const vacia = proyectar(entrada([]));
      const t = totalDePrivadas([a, b, vacia]);
      expect(t.map((h) => h.horizonte)).toEqual([1, 2, 3]);
      for (const h of t) {
        const i = h.horizonte - 1;
        expect(h.xCentavos).toBe(a.meses[i].xCentavos + b.meses[i].xCentavos);
        expect(h.zCentavos).toBe(a.meses[i].zCentavos + b.meses[i].zCentavos);
        expect(h.estimadoCentavos).toBe(a.meses[i].estimadoCentavos + b.meses[i].estimadoCentavos);
        expect(h.reparto.reduce((s, x) => s + x.centavos, 0)).toBe(h.zCentavos);
        expect(h.etiqueta).toBe(etiquetaConfianza(h.confianzaDecimas));
      }
      expect(t[0].yCentavos).toBe(Y_MAIN);
      expect([t[1].yCentavos, t[2].yCentavos]).toEqual([null, null]);
      // La privada sin cohorte (X = 0) no pesa en la confianza.
      const ponderada = Math.round((a.meses[0].xCentavos * a.meses[0].confianzaDecimas + b.meses[0].xCentavos * b.meses[0].confianzaDecimas) / (a.meses[0].xCentavos + b.meses[0].xCentavos));
      expect(t[0].confianzaDecimas).toBe(ponderada);
      expect(t[1].confianzaDecimas).toBeLessThan(t[0].confianzaDecimas);
      expect(t[2].confianzaDecimas).toBeLessThan(t[1].confianzaDecimas);
      // "sin método" solo viene de la privada sin mezcla.
      expect(t[0].reparto.find((s) => s.metodo === 'sin_metodo')?.centavos).toBe(b.meses[0].reparto[3].centavos);
      expect(totalDePrivadas([vacia]).map((h) => [h.xCentavos, h.confianzaDecimas, h.reparto.map((s) => s.porcentajeDecimas)])).toEqual(
        [1, 2, 3].map(() => [0, 0, [0, 0, 0, 0]]),
      );
    });

    it('matriz (R-2, AC-6): 12 columnas de M−11 a M; cada celda = meses pagados en ese periodo (mensual, varios y anualidad)', () => {
      const cols = columnasMatriz(M);
      expect([cols.length, cols[0], cols[11]]).toEqual([12, '2026-01', '2026-12']);
      const h = entrada([B, C, D]).historial;
      const [b, c, d] = celdasMatriz({ ...h, pagos: [...h.pagos, { tagId: 'otro', mes: M, meses: 1, origen: 'ticket' }] }, ['B-mensual-paga-3', 'C-anual', 'D-trimestral'], cols);
      expect(b).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 3]);
      expect(c).toEqual(new Array(12).fill(0)); // las anualidades de 2024-12 y 2025-12 quedan fuera de la ventana
      expect(d).toEqual([0, 0, 3, 0, 0, 3, 0, 0, 3, 0, 0, 3]);
      expect(celdasMatriz({ arranque: null, pagos: [{ tagId: 'Z', mes: '2026-05', meses: 12, origen: 'importado' }] }, ['Z', 'sin-pagos'], cols)).toEqual([
        [0, 0, 0, 0, 12, 0, 0, 0, 0, 0, 0, 0],
        new Array(12).fill(0),
      ]);
    });
  });
});
