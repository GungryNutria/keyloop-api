import { arranqueDesde, CeldaValida, CONSERVAR, FilaHistorial, hastaConCorte, planearHistorial, rangoHistorial, unirHistorial, validarHistorial } from './historial-pagos';

/** Spec 015: reglas puras de la hoja Historial y de la serie `pagosPorPeriodo` (datos sintéticos). */
describe('historial de pagos (spec 015)', () => {
  describe('arranque (D-7)', () => {
    it('es el periodo de la fecha local del primer ticket con el D actual; null sin tickets', () => {
      expect(arranqueDesde(null, 1)).toBeNull();
      expect(arranqueDesde('2026-12-03', 1)).toBe('2026-12');
      // Con D = 10, el 3 de diciembre aún es el periodo de noviembre.
      expect(arranqueDesde('2026-12-03', 10)).toBe('2026-11');
      expect(arranqueDesde('2026-12-10', 10)).toBe('2026-12');
    });
  });

  describe('unirHistorial (D-6, AC-4)', () => {
    const importado = [
      { tagId: 'A', mes: '2026-10', meses: 1 },
      { tagId: 'A', mes: '2026-11', meses: 12 },
      { tagId: 'A', mes: '2026-12', meses: 1 }, // mes de arranque: lo cubre el ticket
      { tagId: 'B', mes: '2026-09', meses: 0 }, // celda retirada (D-2)
    ];
    const renglones = [
      { tagId: 'A', fechaLocal: '2026-12-05', meses: 2 },
      { tagId: 'A', fechaLocal: '2026-12-20', meses: 1 },
      { tagId: 'B', fechaLocal: '2027-01-02', meses: 12 },
      { tagId: 'B', fechaLocal: '2027-01-03', meses: 0 },
    ];

    it('importado antes del arranque y > 0, más tickets por periodo sumados; el mes de arranque solo como ticket', () => {
      expect(unirHistorial('2026-12', importado, renglones, 1)).toEqual({
        arranque: '2026-12',
        pagos: [
          { tagId: 'A', mes: '2026-10', meses: 1, origen: 'importado' },
          { tagId: 'A', mes: '2026-11', meses: 12, origen: 'importado' },
          { tagId: 'A', mes: '2026-12', meses: 3, origen: 'ticket' },
          { tagId: 'B', mes: '2027-01', meses: 12, origen: 'ticket' },
        ],
      });
    });

    it('mutación "sin corte al leer": un importado del mes de arranque se contaría dos veces', () => {
      const r = unirHistorial('2026-12', importado, renglones, 1);
      expect(r.pagos.filter((p) => p.tagId === 'A' && p.mes === '2026-12')).toEqual([{ tagId: 'A', mes: '2026-12', meses: 3, origen: 'ticket' }]);
    });

    it('sin arranque todo lo importado cuenta; los renglones siguen el periodo de D', () => {
      const r = unirHistorial(null, importado, [{ tagId: 'C', fechaLocal: '2026-12-03', meses: 1 }], 10);
      expect(r.pagos).toEqual([
        { tagId: 'A', mes: '2026-10', meses: 1, origen: 'importado' },
        { tagId: 'A', mes: '2026-11', meses: 12, origen: 'importado' },
        { tagId: 'A', mes: '2026-12', meses: 1, origen: 'importado' },
        { tagId: 'C', mes: '2026-11', meses: 1, origen: 'ticket' },
      ]);
    });

    it('ordena por TAG, mes y origen', () => {
      const r = unirHistorial(null, [{ tagId: 'B', mes: '2026-01', meses: 1 }, { tagId: 'A', mes: '2026-02', meses: 1 }], [{ tagId: 'A', fechaLocal: '2026-02-01', meses: 1 }, { tagId: 'A', fechaLocal: '2026-01-01', meses: 1 }], 1);
      expect(r.pagos.map((p) => `${p.tagId}${p.mes}${p.origen}`)).toEqual(['A2026-01ticket', 'A2026-02importado', 'A2026-02ticket', 'B2026-01importado']);
    });

    it('renglones del mismo día de varios TAGs caen en el mismo periodo de D (periodo memorizado por fecha)', () => {
      const r = unirHistorial(null, [], [{ tagId: 'B', fechaLocal: '2026-12-03', meses: 1 }, { tagId: 'A', fechaLocal: '2026-12-03', meses: 2 }, { tagId: 'A', fechaLocal: '2026-12-12', meses: 1 }], 10);
      expect(r.pagos).toEqual([
        { tagId: 'A', mes: '2026-11', meses: 2, origen: 'ticket' },
        { tagId: 'A', mes: '2026-12', meses: 1, origen: 'ticket' },
        { tagId: 'B', mes: '2026-11', meses: 1, origen: 'ticket' },
      ]);
    });

    it('SCRUM-36: una serie de 300,000 periodos TAG × mes no desborda la pila (antes: push(...spread) → RangeError)', () => {
      const renglones = Array.from({ length: 300_000 }, (_, i) => ({ tagId: `T${String(i % 6000).padStart(5, '0')}`, fechaLocal: `${2000 + Math.floor(i / 6000 / 12)}-${String(1 + (Math.floor(i / 6000) % 12)).padStart(2, '0')}-15`, meses: 1 }));
      const r = unirHistorial(null, [], renglones, 1);
      expect(r.pagos).toHaveLength(300_000);
      expect(r.pagos[0]).toEqual({ tagId: 'T00000', mes: '2000-01', meses: 1, origen: 'ticket' });
      expect(r.pagos[r.pagos.length - 1]).toEqual({ tagId: 'T05999', mes: '2004-02', meses: 1, origen: 'ticket' });
    });

    it('SCRUM-36: 200,000 celdas de un solo TAG tampoco desbordan la pila (el grupo por TAG se copia sin spread)', () => {
      // Celdas importadas repetidas del mismo TAG y mes no se fusionan: un solo grupo de 200,000 renglones.
      const importado = Array.from({ length: 200_000 }, () => ({ tagId: 'UNICO', mes: '2024-01', meses: 1 }));
      const r = unirHistorial(null, importado, [{ tagId: 'UNICO', fechaLocal: '2024-02-15', meses: 2 }], 1);
      expect(r.pagos).toHaveLength(200_001);
      expect(r.pagos[200_000]).toEqual({ tagId: 'UNICO', mes: '2024-02', meses: 2, origen: 'ticket' });
    });
  });

  describe('validarHistorial (R-4, AC-9)', () => {
    const f = (fila: number, tag: string, mes: string, meses: string): FilaHistorial => ({ fila, tag, mes, meses });
    const existe = (n: string) => n !== '99999999';

    it('omite por motivo sin abortar; la primera fila gana en un TAG y mes repetido; el valor inválido conserva', () => {
      const v = validarHistorial([
        f(2, '10000001', '2026-01', '1'),
        f(3, '10000001', '2026-01-01', '5'), // repetido: gana la fila 2
        f(4, '1000001', '2026-01', '1'),
        f(5, '10000001', '2026-13', '1'),
        f(6, '10000001', '2022-02', '1'),
        f(7, '99999999', '2026-01', '1'),
        f(8, '99999999', '2026-02', '1'),
        f(9, '10000001', '2026-02', '-1'),
        f(10, '10000001', '2026-03', '1.5'),
        f(11, '10000001', '2026-04', 'dos'),
        f(12, '10000001', '2026-05', '121'),
        f(13, '10000001', '2026-06', '0'), // 0 explícito: sin pago, válido
        f(14, ' 10000002 ', '2022-03', '120'),
      ], existe);
      expect(v.omitidas).toEqual({ tagInvalido: 1, mesInvalido: 1, anteriorA2022: 1, tagInexistente: 2, tagRepetido: 1, valorInvalido: 4 });
      expect([...v.inexistentes]).toEqual([['99999999', 7]]);
      expect(v.celdas).toEqual([
        { fila: 2, numero: '10000001', mes: '2026-01', meses: 1 },
        { fila: 9, numero: '10000001', mes: '2026-02', meses: null },
        { fila: 10, numero: '10000001', mes: '2026-03', meses: null },
        { fila: 11, numero: '10000001', mes: '2026-04', meses: null },
        { fila: 12, numero: '10000001', mes: '2026-05', meses: null },
        { fila: 13, numero: '10000001', mes: '2026-06', meses: 0 },
        { fila: 14, numero: '10000002', mes: '2022-03', meses: 120 },
      ]);
    });
  });

  describe('rango y corte (D-5)', () => {
    it('rango de las celdas; null sin celdas', () => {
      expect(rangoHistorial([])).toBeNull();
      const c = (mes: string): CeldaValida => ({ fila: 1, numero: '1', mes, meses: 1 });
      expect(rangoHistorial([c('2024-05'), c('2023-01'), c('2025-02'), c('2024-01')])).toEqual({ desde: '2023-01', hasta: '2025-02' });
    });

    it('hasta con corte: el anterior al arranque si el archivo llega más lejos', () => {
      expect(hastaConCorte('2026-11', null)).toBe('2026-11');
      expect(hastaConCorte('2026-11', '2026-12')).toBe('2026-11');
      expect(hastaConCorte('2026-12', '2026-12')).toBe('2026-11');
      expect(hastaConCorte('2026-10', '2027-03')).toBe('2026-10');
    });
  });

  describe('planearHistorial (D-2, AC-3, AC-6)', () => {
    const c = (numero: string, mes: string, meses: number | null): CeldaValida => ({ fila: 1, numero, mes, meses });
    const nada = () => new Map<string, number>();

    it('sin celdas no hay plan', () => {
      expect(planearHistorial([], null, nada)).toEqual({ plan: null, conteos: { nuevas: 0, actualizadas: 0, sinCambios: 0, aCero: 0, traslape: 0 } });
    });

    it('clasifica contra lo guardado: nueva, actualizada, sin cambios, conservar y a cero lo retirado dentro del rango', () => {
      const guardado = new Map([
        ['10000001', new Map([['2026-01', 1], ['2026-02', 3], ['2026-03', 2], ['2026-04', 1], ['2025-12', 4]])],
      ]);
      const r = planearHistorial(
        [c('10000001', '2026-01', 1), c('10000001', '2026-02', 2), c('10000001', '2026-04', null), c('10000001', '2026-05', 12), c('10000002', '2026-05', 1)],
        null,
        (n) => guardado.get(n) ?? new Map(),
      );
      // 2026-03 (guardado 2) ya no viene: pasa a 0; 2025-12 queda fuera del rango del archivo y no se toca; 2026-04 inválido se conserva.
      expect(r.conteos).toEqual({ nuevas: 2, actualizadas: 1, sinCambios: 1, aCero: 1, traslape: 0 });
      expect(r.plan).toEqual({
        desde: '2026-01', hasta: '2026-05', numeros: ['10000001', '10000002'],
        celdas: [0, 0, 1, 0, 1, 2, 0, 3, CONSERVAR, 0, 4, 12, 1, 4, 1],
      });
    });

    it('corte: del arranque en adelante es traslape y no entra; sin cortar lo guardado posterior', () => {
      const guardado = new Map([['10000001', new Map([['2026-12', 1]])]]);
      const r = planearHistorial([c('10000001', '2026-10', 1), c('10000001', '2026-11', 1), c('10000001', '2026-12', 1), c('10000001', '2027-01', 1)], '2026-12', (n) => guardado.get(n) ?? new Map());
      expect(r.conteos).toEqual({ nuevas: 2, actualizadas: 0, sinCambios: 0, aCero: 0, traslape: 2 });
      expect(r.plan).toMatchObject({ desde: '2026-10', hasta: '2026-11', celdas: [0, 0, 1, 0, 1, 1] });
    });

    it('R-1: un 0 explícito es "sin pago": no entra al upsert; sobre un guardado > 0 cuenta en aCero; sin nada guardado no cuenta', () => {
      const guardado = new Map([['10000001', new Map([['2026-01', 3]])]]);
      const r = planearHistorial([c('10000001', '2026-01', 0), c('10000002', '2026-01', 0)], null, (n) => guardado.get(n) ?? new Map());
      expect(r.conteos).toEqual({ nuevas: 0, actualizadas: 0, sinCambios: 0, aCero: 1, traslape: 0 });
      // Ambos TAGs quedan presentes (su rango se reemplaza) y ninguna celda se escribe.
      expect(r.plan).toEqual({ desde: '2026-01', hasta: '2026-01', numeros: ['10000001', '10000002'], celdas: [] });
    });

    it('R-2: una celda inválida en un mes ≥ arranque no es traslape (un solo motivo); un 0 sí lo es', () => {
      const r = planearHistorial([c('10000001', '2026-11', 1), c('10000001', '2026-12', null), c('10000001', '2027-01', 0)], '2026-12', nada);
      expect(r.conteos).toEqual({ nuevas: 1, actualizadas: 0, sinCambios: 0, aCero: 0, traslape: 1 });
      expect(r.plan?.celdas).toEqual([0, 0, 1]);
    });

    it('todo en traslape: sin plan', () => {
      const r = planearHistorial([c('10000001', '2026-12', 1)], '2026-12', nada);
      expect(r).toEqual({ plan: null, conteos: { nuevas: 0, actualizadas: 0, sinCambios: 0, aCero: 0, traslape: 1 } });
    });
  });
});
