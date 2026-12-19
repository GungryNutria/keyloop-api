import { formaDePago, gastoYtdPorMes, porcentajeDecimas, productividadPorHora, promedioCentavos, promedioDecimas, tablaConTotales } from './reporte-cierre';

describe('reporte de cierre: redondeo único en décimas (spec 012, D-3, R-7)', () => {
  it('AC-6: 33.333 % → 333 (33.3) y 12.05 % → 121 (12.1), mitad hacia arriba', () => {
    expect(porcentajeDecimas(1, 3)).toBe(333);
    expect(porcentajeDecimas(1205, 10_000)).toBe(121);
    expect(porcentajeDecimas(1204, 10_000)).toBe(120);
    expect(porcentajeDecimas(2, 3)).toBe(667);
    expect(porcentajeDecimas(5, 5)).toBe(1000);
    expect(porcentajeDecimas(0, 7)).toBe(0);
  });

  it('AC-6: promedios 12.05 → 121 y 33.333… → 333', () => {
    expect(promedioDecimas(241, 20)).toBe(121);
    expect(promedioDecimas(100, 3)).toBe(333);
    expect(promedioDecimas(7, 1)).toBe(70);
  });

  it('AC-4: sin división entre cero', () => {
    expect([porcentajeDecimas(0, 0), promedioDecimas(0, 0), promedioCentavos(0, 0)]).toEqual([0, 0, 0]);
  });

  it('dinero al centavo: 100.00 / 3 → 33.33; 0.05 / 2 → 0.03 (mitad hacia arriba)', () => {
    expect(promedioCentavos(10_000, 3)).toBe(3_333);
    expect(promedioCentavos(5, 2)).toBe(3);
  });

  it('exacto con montos grandes (sin error de coma flotante)', () => {
    expect(porcentajeDecimas(Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER)).toBe(1000);
    expect(porcentajeDecimas(4_503_599_627_370_495, Number.MAX_SAFE_INTEGER)).toBe(500);
  });

  it('rechaza negativos y no enteros', () => {
    expect(() => porcentajeDecimas(-1, 3)).toThrow(RangeError);
    expect(() => porcentajeDecimas(1, 2.5)).toThrow(RangeError);
    expect(() => promedioDecimas(1.5, 2)).toThrow(RangeError);
    expect(() => promedioDecimas(1, -2)).toThrow(RangeError);
    expect(() => promedioCentavos(-1, 2)).toThrow(RangeError);
    expect(() => promedioCentavos(1, Number.NaN)).toThrow(RangeError);
  });
});

describe('tablas con totales (R-1, AC-1)', () => {
  it('fila y columna de total; neto con negativos', () => {
    const t = tablaConTotales([
      { etiqueta: 'ingresos', valores: [10_000, 250_000, 3_000_000] },
      { etiqueta: 'gastos', valores: [-12_000, -50_000, -400_000] },
    ]);
    expect(t).toEqual({
      filas: [
        { etiqueta: 'ingresos', valores: [10_000, 250_000, 3_000_000], total: 3_260_000 },
        { etiqueta: 'gastos', valores: [-12_000, -50_000, -400_000], total: -462_000 },
      ],
      totalesColumna: [-2_000, 200_000, 2_600_000],
      granTotal: 2_798_000,
    });
    expect(t.granTotal).toBe(t.filas.reduce((s, f) => s + f.total, 0));
  });

  it('tabla vacía y validaciones', () => {
    expect(tablaConTotales([])).toEqual({ filas: [], totalesColumna: [], granTotal: 0 });
    expect(() => tablaConTotales([{ etiqueta: 'a', valores: [1, 2] }, { etiqueta: 'b', valores: [1] }])).toThrow('no tiene 2 columnas');
    expect(() => tablaConTotales([{ etiqueta: 'a', valores: [1.5] }])).toThrow(RangeError);
  });
});

describe('forma de pago y PIE (R-2, R-3, AC-2)', () => {
  it('orden fijo, faltantes en cero y gran total = suma de segmentos', () => {
    const f = formaDePago({ transferencia: 10_000, efectivo: 20_000 });
    expect(f).toEqual({
      segmentos: [
        { metodo: 'efectivo', centavos: 20_000, porcentajeDecimas: 667 },
        { metodo: 'tarjeta', centavos: 0, porcentajeDecimas: 0 },
        { metodo: 'transferencia', centavos: 10_000, porcentajeDecimas: 333 },
        { metodo: 'en_linea', centavos: 0, porcentajeDecimas: 0 },
      ],
      granTotalCentavos: 30_000,
    });
    expect(f.granTotalCentavos).toBe(f.segmentos.reduce((s, x) => s + x.centavos, 0));
  });

  it('periodo sin cobros: todo en cero', () => {
    expect(formaDePago({}).segmentos.map((s) => [s.centavos, s.porcentajeDecimas])).toEqual([[0, 0], [0, 0], [0, 0], [0, 0]]);
    expect(() => formaDePago({ tarjeta: -1 })).toThrow(RangeError);
  });
});

describe('forma de pago con pagos en línea (spec 020 F2, AC-20)', () => {
  it('en_linea es un segmento más, al final, y cuenta en el gran total', () => {
    const f = formaDePago({ efectivo: 30_000, en_linea: 10_000 });
    expect(f.segmentos.map((s) => [s.metodo, s.centavos, s.porcentajeDecimas])).toEqual([
      ['efectivo', 30_000, 750], ['tarjeta', 0, 0], ['transferencia', 0, 0], ['en_linea', 10_000, 250],
    ]);
    expect(f.granTotalCentavos).toBe(40_000);
  });
});

describe('gasto YTD por mes (R-4, AC-3)', () => {
  it('enero al mes de la fecha, meses sin gasto en cero y % sobre el total YTD (suma 100.0 ± redondeo)', () => {
    const r = gastoYtdPorMes('2026-03-15', [
      { mes: '2026-03', centavos: 100 },
      { mes: '2026-01', centavos: 100 },
    ]);
    expect(r).toEqual({
      meses: [
        { mes: '2026-01', centavos: 100, porcentajeDecimas: 500 },
        { mes: '2026-02', centavos: 0, porcentajeDecimas: 0 },
        { mes: '2026-03', centavos: 100, porcentajeDecimas: 500 },
      ],
      totalCentavos: 200,
    });
    const tercios = gastoYtdPorMes('2026-03-01', ['2026-01', '2026-02', '2026-03'].map((mes) => ({ mes, centavos: 1 })));
    const suma = tercios.meses.reduce((s, m) => s + m.porcentajeDecimas, 0);
    expect(suma).toBe(999);
    expect(Math.abs(suma - 1000)).toBeLessThanOrEqual(tercios.meses.length);
  });

  it('año sin gastos y validaciones', () => {
    expect(gastoYtdPorMes('2026-01-31', [])).toEqual({ meses: [{ mes: '2026-01', centavos: 0, porcentajeDecimas: 0 }], totalCentavos: 0 });
    expect(gastoYtdPorMes('2026-12-14', []).meses).toHaveLength(12);
    expect(() => gastoYtdPorMes('2026-13-01', [])).toThrow('fecha inválida');
    expect(() => gastoYtdPorMes('2026-03-01', [{ mes: '2026-04', centavos: 1 }])).toThrow('fuera del año');
    expect(() => gastoYtdPorMes('2026-03-01', [{ mes: '2025-12', centavos: 1 }])).toThrow('fuera del año');
    expect(() => gastoYtdPorMes('2026-03-01', [{ mes: '2026-01', centavos: 1 }, { mes: '2026-01', centavos: 2 }])).toThrow('repetido');
    expect(() => gastoYtdPorMes('2026-03-01', [{ mes: '2026-01', centavos: -1 }])).toThrow(RangeError);
  });
});

describe('productividad por hora (R-5, D-2, AC-4)', () => {
  it('ordena por hora, ticket promedio con centavos y tickets por hora con un decimal', () => {
    const p = productividadPorHora(
      [
        { hora: 10, tickets: 3, totalCentavos: 100_000 },
        { hora: 9, tickets: 2, totalCentavos: 50_000 },
        { hora: 14, tickets: 0, totalCentavos: 0 },
      ],
      4,
    );
    expect(p).toEqual({
      horas: [
        { hora: 9, tickets: 2, totalCentavos: 50_000, ticketPromedioCentavos: 25_000 },
        { hora: 10, tickets: 3, totalCentavos: 100_000, ticketPromedioCentavos: 33_333 },
      ],
      totalTickets: 5,
      totalCentavos: 150_000,
      horasConActividad: 2,
      ticketsPorHoraDecimas: 25,
      ticketPromedioCentavos: 30_000,
      clientesAtendidos: 4,
    });
  });

  it('AC-4: día sin tickets → ceros, sin división entre cero', () => {
    expect(productividadPorHora([], 0)).toEqual({
      horas: [],
      totalTickets: 0,
      totalCentavos: 0,
      horasConActividad: 0,
      ticketsPorHoraDecimas: 0,
      ticketPromedioCentavos: 0,
      clientesAtendidos: 0,
    });
  });

  it('validaciones', () => {
    const p = (hora: number, tickets = 1, totalCentavos = 1) => () => productividadPorHora([{ hora, tickets, totalCentavos }], 0);
    expect(p(24)).toThrow('hora inválida');
    expect(p(-1)).toThrow('hora inválida');
    expect(p(1.5)).toThrow('hora inválida');
    expect(p(3, 0, 5)).toThrow('sin tickets');
    expect(p(3, -1)).toThrow(RangeError);
    expect(p(3, 1, 0.5)).toThrow(RangeError);
    expect(() => productividadPorHora([{ hora: 1, tickets: 1, totalCentavos: 1 }, { hora: 1, tickets: 1, totalCentavos: 1 }], 0)).toThrow('repetida');
    expect(() => productividadPorHora([], -1)).toThrow(RangeError);
  });
});
