import { entradaF1, ESPERADO_F1, FECHA } from '../../../test/escenarios/reporte-f1';
import { entradaPesada } from '../../../test/escenarios/reporte-completo';
import { armarReporte, type EntradaReporte } from './armar';
import { decimal, dinero, NOTA_AJUSTES, porcentaje, reporteImprimible, textoMeses } from './pdf/reporte-imprimible';

describe('armarReporte: cifras F1 del diseño (frames 14 y 17 a 19)', () => {
  const r = armarReporte(entradaF1());
  const E = ESPERADO_F1;

  it('AC-1: DÍA, MTD y YTD con fila y columna de total (valores = [ingresos, −gastos]); sin total entre periodos (D-10)', () => {
    for (const p of ['dia', 'mtd', 'ytd'] as const) {
      const e = E[p];
      const t = r.resultados[p];
      expect(t.filas).toEqual([
        { etiqueta: 'efectivo', valores: [e.efectivo, -e.gastos], total: e.efectivo - e.gastos },
        { etiqueta: 'tarjeta', valores: [e.tarjeta, 0], total: e.tarjeta },
        { etiqueta: 'transferencia', valores: [e.transferencia, 0], total: e.transferencia },
      ]);
      const ingresos = e.efectivo + e.tarjeta + e.transferencia;
      expect([t.totalesColumna, t.granTotal]).toEqual([[ingresos, -e.gastos], ingresos - e.gastos]);
    }
    expect(Object.keys(r.resultados)).toEqual(['dia', 'mtd', 'ytd']);
    // `metodos` del rango YTD (API-5): transferencia está inactiva pero tiene tickets en el año.
    expect(r.metodos).toEqual(['efectivo', 'tarjeta', 'transferencia']);
  });

  it('AC-2: forma de pago por periodo; el gran total es la suma de sus segmentos; % redondeados por separado', () => {
    const casos = [['dia', E.pctDia], ['mtd', E.pctMtd], ['ytd', E.pctYtd]] as const;
    for (const [p, pct] of casos) {
      const fp = r.formaDePago[p];
      expect(fp.granTotalCentavos).toBe(fp.segmentos.reduce((s, x) => s + x.centavos, 0));
      expect(fp.segmentos.map((s) => s.porcentajeDecimas)).toEqual(pct);
    }
    expect(r.formaDePago.dia.granTotalCentavos).toBe(1_465_000);
    expect(E.pctDia.reduce((s, x) => s + x, 0)).toBe(1001);
  });

  it('AC-3: gasto YTD por mes; meses antes de datosDesde en nulo ("Sin datos")', () => {
    expect(r.gastosYtdPorMes.meses.slice(0, 9).every((m) => m.centavos === null && m.porcentajeDecimas === null)).toBe(true);
    expect(r.gastosYtdPorMes.meses.slice(9).map((m) => [m.mes, m.centavos, m.porcentajeDecimas])).toEqual(Object.entries(E.gastoMes).map(([m, [c, p]]) => [m, c, p]));
    expect(r.gastosYtdPorMes.totalCentavos).toBe(E.ytd.gastos);
  });

  it('AC-4: productividad de la primera a la última hora con cobros en caja (spec 037, sustituye D-11) y clientes atendidos (D-2)', () => {
    expect(r.productividad).toMatchObject(E.productividad);
    expect(r.productividad.horas.map((h) => h.hora)).toEqual([8, 9, 10, 11, 12, 13, 14, 15, 16, 17]);
    expect(r.productividad.horas.filter((h) => h.tickets === 0).map((h) => h.hora)).toEqual([12, 14, 15]);
  });

  it('AC-5: recaudación diaria del 1 al 14 con días en cero y su % del mes', () => {
    expect(r.recaudacionDiaria.dias).toHaveLength(14);
    const d12 = r.recaudacionDiaria.dias[11];
    const d14 = r.recaudacionDiaria.dias[13];
    expect([d12.efectivoCentavos, d12.tarjetaCentavos, d12.transferenciaCentavos, d12.porcentajeDecimas]).toEqual(E.recaudacion[12]);
    expect([d14.efectivoCentavos, d14.tarjetaCentavos, d14.transferenciaCentavos, d14.porcentajeDecimas]).toEqual(E.recaudacion[14]);
    expect(r.recaudacionDiaria.dias[5]).toMatchObject({ dia: 6, totalCentavos: 0, porcentajeDecimas: 0 });
    expect(r.recaudacionDiaria.total.totalCentavos).toBe(E.recaudacion.total);
  });

  it('gastos del día por folio, con el cancelado listado y fuera del total; estado cerrado con el bloque del snapshot', () => {
    expect(r.gastosDelDia.items.map((g) => [g.folio, g.estado])).toEqual([[13, 'cancelado'], [14, 'registrado'], [15, 'cancelado'], [16, 'registrado']]);
    expect(r.gastosDelDia.totalCentavos).toBe(E.dia.gastos);
    expect(r.estado).toBe('cerrado');
    expect([r.mtdDesde, r.ytdDesde, r.datosDesde]).toEqual(['2026-12-01', '2026-01-01', '2026-10-01']);
  });

  it('AC-4/AC-6: un día sin tickets ni gastos ni cierre da ceros y porcentajes nulos (sin dividir entre cero)', () => {
    const v = armarReporte({ ...entradaF1({ cerrado: false }), ingresosPorDia: [], gastosPorDia: [], ticketsDelDia: [], gastosDelDia: [], datosDesde: null, metodosActivos: ['efectivo'] });
    expect(v.estado).toBe('abierto');
    expect(v.metodos).toEqual(['efectivo']);
    expect(v.formaDePago.dia).toEqual({ segmentos: [{ metodo: 'efectivo', centavos: 0, porcentajeDecimas: null }], granTotalCentavos: 0 });
    expect(v.productividad).toMatchObject({ clientesAtendidos: 0, tickets: 0, horasConActividad: 0, horasDeReloj: 0, primeraHora: null, ultimaHora: null, ticketsPorHoraDecimas: 0, ticketPromedioCentavos: 0 });
    expect(v.recaudacionDiaria.dias.every((d) => d.porcentajeDecimas === null)).toBe(true);
    expect(v.gastosYtdPorMes.meses.every((m) => m.centavos === null)).toBe(true);
  });

  it('los gastos van en la fila Efectivo aunque el efectivo esté inactivo y sin tickets', () => {
    const v = armarReporte({ ...entradaF1(), metodosActivos: ['tarjeta'], ingresosPorDia: [{ fecha: FECHA, metodo: 'tarjeta', centavos: 100, tickets: 1 }] });
    expect(v.metodos).toEqual(['efectivo', 'tarjeta']);
    expect(v.resultados.dia.totalesColumna).toEqual([100, -E.dia.gastos]);
  });

  it('rechaza una fecha inválida', () => {
    expect(() => armarReporte({ ...entradaF1(), fecha: '2026-13-01' })).toThrow(RangeError);
  });
});

describe('reporteImprimible: un decimal solo en % y promedios; el dinero con centavos (AC-6, H-8)', () => {
  const imp = reporteImprimible(armarReporte(entradaF1()), { generadoEl: { fecha: '2026-12-15', hora: '08:12' }, generadoPor: 'super.norte' });

  it('formatea como el diseño (frames 17 a 19)', () => {
    expect(imp.encabezado).toEqual({
      titulo: 'Reporte de cierre de caja',
      subtitulo: 'InnovAccess · Demo Norte · lunes 14 de diciembre de 2026',
      estado: 'Día cerrado por super.norte · 14 dic 2026, 21:03',
      periodos: 'MTD 1–14 dic 2026 · YTD 1 ene–14 dic 2026 · datos desde 1 oct 2026',
    });
    expect(imp.pie).toBe('Reporte de cierre · Demo Norte · lun 14 dic 2026 · Generado el 15 dic 2026, 08:12 por super.norte');
    expect(imp.resultados.filas[0]).toEqual({ metodo: 'Efectivo', celdas: ['$6,250.00', '-$1,680.00', '$4,570.00', '$70,640.00', '-$23,473.00', '$47,167.00', '$268,315.00', '-$157,628.00', '$110,687.00'] });
    expect(imp.resultados.filas[1].celdas.slice(0, 3)).toEqual(['$3,600.00', '—', '$3,600.00']);
    expect(imp.pagos.map((p) => [p.etiqueta, p.granTotal, p.totalPorcentaje])).toEqual([['DÍA · 14 dic 2026', '$14,650.00', '100.0 %'], ['MTD · dic 2026', '$181,830.00', '100.0 %'], ['YTD · 2026', '$576,000.00', '100.0 %']]);
    expect(imp.pagos[0].segmentos.map((s) => s.porcentaje)).toEqual(['42.7 %', '24.6 %', '32.8 %']);
    expect(imp.caja.titulo).toBe('Efectivo en caja · al cierre, 21:03');
    expect(imp.caja.filas?.map((f) => f.valor)).toEqual(['$4,215.30', '$6,850.00', '$2,325.50', '$6,000.00', '$2,739.80', '$8,689.80 · Faltan $50.00', '+$45.50']);
    expect(imp.productividad.valores).toEqual(['15', '17', '10', '1.7', '$861.76']);
    expect(imp.recaudacion.filas[13]).toEqual(['14', '$6,250.00', '$3,600.00', '$4,800.00', '$14,650.00', '8.1 %']);
    expect(imp.recaudacion.total).toEqual(['Total MTD', '$70,640.00', '$48,390.00', '$62,800.00', '$181,830.00', '100.0 %']);
    expect(imp.gastosYtd.filas[0]).toEqual({ mes: 'Enero', gasto: 'Sin datos', porcentaje: '—', sinDatos: true });
    expect(imp.gastosYtd.filas.slice(9).map((f) => [f.gasto, f.porcentaje])).toEqual([['$61,240.00', '38.9 %'], ['$72,915.00', '46.3 %'], ['$23,473.00', '14.9 %']]);
    expect(imp.gastosDia.filas.map((g) => g.celdas)).toEqual([
      ['13', '08:31', 'Focos para la caseta', '—', 'caja.norte', 'Cancelado', '$320.00'],
      ['14', '09:12', 'Garrafones de agua', 'Administración', 'caja.norte', 'Registrado', '$180.00'],
      ['15', '12:05', 'Material de limpieza', '—', 'caja.norte', 'Cancelado', '$645.50'],
      ['16', '17:40', 'Pago de jardinería (quincena)', 'Administración', 'super.norte', 'Registrado', '$1,500.00'],
    ]);
    expect(imp.gastosDia.total).toBe('$1,680.00');
  });

  it('día sin cerrar y sin datos: rayas en % y "Día sin cerrar"', () => {
    const v = reporteImprimible(
      armarReporte({ ...entradaF1({ cerrado: false }), ingresosPorDia: [], gastosPorDia: [], ticketsDelDia: [], gastosDelDia: [], datosDesde: null }),
      { generadoEl: { fecha: '2026-12-15', hora: '08:12' }, generadoPor: 'super.norte' },
    );
    expect(v.encabezado.estado).toBe('Día sin cerrar');
    expect(v.encabezado.periodos).toBe('MTD 1–14 dic 2026 · YTD 1 ene–14 dic 2026');
    expect(v.caja).toEqual({ titulo: 'Efectivo en caja', filas: null, sinCerrar: 'Día sin cerrar: el efectivo en caja aparece cuando se cierre el día.', avisos: [] });
    expect(v.pagos[0]).toMatchObject({ granTotal: '$0.00', totalPorcentaje: '—' });
    expect(v.productividad.valores).toEqual(['0', '0', '0', '0.0', '$0.00']);
    expect(v.recaudacion.total.at(-1)).toBe('—');
  });
});

describe('formato del PDF: signo en décimas y dinero', () => {
  it('decimal() conserva el signo aunque la parte entera sea 0', () => {
    expect([decimal(24), decimal(0), decimal(-5), decimal(-24), decimal(1000)]).toEqual(['2.4', '0.0', '-0.5', '-2.4', '100.0']);
    expect([porcentaje(-5), porcentaje(null), dinero(-84_000), dinero(5)]).toEqual(['-0.5 %', '—', '-$840.00', '$0.05']);
  });
});

describe('spec 019: fila "− Reembolsos" y reembolsos en efectivo en caja', () => {
  const E = ESPERADO_F1;
  const meta = { generadoEl: { fecha: '2026-12-15', hora: '08:12' }, generadoPor: 'super.norte' };
  const reembolsosPorDia = [
    { fecha: '2026-11-10', metodo: 'transferencia' as const, centavos: 10_000 }, // solo YTD
    { fecha: '2026-12-03', metodo: 'efectivo' as const, centavos: 5_000 }, // MTD y YTD
    { fecha: FECHA, metodo: 'efectivo' as const, centavos: 120_000 },
    { fecha: FECHA, metodo: 'transferencia' as const, centavos: 90_000 },
  ];
  const delDia = [
    { id: 'r1', tipo: 'suspension' as const, en: '2026-12-14T22:10:00.000Z', hora: '16:10', concepto: 'Suspensión del TAG 10000001', titularNombre: 'María', autorizoPor: { id: 's', nombre: 'super.norte' }, metodo: 'efectivo' as const, montoCentavos: 120_000, ticketFolios: [1301, 1342], ticketFecha: null },
  ];
  const base = entradaF1();
  const conCaja = base.efectivoEnCaja ? { ...base.efectivoEnCaja, reembolsosEfectivoCentavos: 120_000 } : null;
  const r = armarReporte({ ...base, reembolsosPorDia, reembolsosDelDia: delDia, efectivoEnCaja: conCaja });

  it('DÍA, MTD y YTD: la fila lleva el total en negativo y su desglose; el neto de cada método no cambia y el Total los descuenta', () => {
    const casos = [['dia', E.dia, -210_000, [-120_000, -90_000]], ['mtd', E.mtd, -215_000, [-125_000, -90_000]], ['ytd', E.ytd, -225_000, [-125_000, -100_000]]] as const;
    for (const [p, e, total, [ef, tr]] of casos) {
      const t = r.resultados[p];
      const ingresos = e.efectivo + e.tarjeta + e.transferencia;
      expect(t.filas[0]).toEqual({ etiqueta: 'efectivo', valores: [e.efectivo, -e.gastos], total: e.efectivo - e.gastos });
      expect(t.reembolsos).toEqual({ totalCentavos: total, porMetodo: [{ metodo: 'efectivo', centavos: ef }, { metodo: 'transferencia', centavos: tr }] });
      expect([t.totalesColumna, t.granTotal]).toEqual([[ingresos, -e.gastos], ingresos - e.gastos + total]);
    }
    // Forma de pago y recaudación no cambian (son ingresos).
    expect(r.formaDePago).toEqual(armarReporte(base).formaDePago);
    expect(r.recaudacionDiaria).toEqual(armarReporte(base).recaudacionDiaria);
    expect(r.reembolsosDelDia).toEqual(delDia);
  });

  it('solo los métodos con reembolsos en el año, con 0 en los periodos sin ellos', () => {
    const v = armarReporte({ ...base, reembolsosPorDia: [{ fecha: '2026-11-10', metodo: 'transferencia', centavos: 10_000 }] });
    expect([v.resultados.dia.reembolsos, v.resultados.ytd.reembolsos]).toEqual([
      { totalCentavos: 0, porMetodo: [{ metodo: 'transferencia', centavos: 0 }] },
      { totalCentavos: -10_000, porMetodo: [{ metodo: 'transferencia', centavos: -10_000 }] },
    ]);
    expect(v.resultados.dia.granTotal).toBe(armarReporte(base).resultados.dia.granTotal);
  });

  it('T-0 019 (Q1): las devoluciones a la tarjeta van en la fila como «En línea», después de efectivo y transferencia, y el Total las descuenta', () => {
    const v = armarReporte({ ...base, reembolsosPorDia: [...reembolsosPorDia, { fecha: FECHA, metodo: 'en_linea', centavos: 9_000 }] });
    expect(v.resultados.dia.reembolsos).toEqual({
      totalCentavos: -219_000, porMetodo: [{ metodo: 'efectivo', centavos: -120_000 }, { metodo: 'transferencia', centavos: -90_000 }, { metodo: 'en_linea', centavos: -9_000 }],
    });
    expect(v.resultados.dia.granTotal).toBe(r.resultados.dia.granTotal - 9_000);
    expect(reporteImprimible(v, meta).resultados.reembolsos?.metodos.map((x) => x.metodo)).toEqual(['Efectivo', 'Transferencia', 'En línea']);
  });

  it('sin reembolsos en el año la tabla es la de siempre (sin la clave) y reembolsosDelDia va vacío', () => {
    const v = armarReporte({ ...base, reembolsosPorDia: [] });
    expect('reembolsos' in v.resultados.dia).toBe(false);
    expect(v.resultados).toEqual(armarReporte(base).resultados);
    expect(v.reembolsosDelDia).toEqual([]);
    expect(reporteImprimible(v, meta).resultados.reembolsos).toBeNull();
  });

  it('PDF: la fila "– Reembolsos" con rayas en Ingresos y Gastos, el desglose por método, y la línea de reembolsos en efectivo en caja', () => {
    const imp = reporteImprimible(r, meta);
    expect(imp.resultados.reembolsos).toEqual({
      celdas: ['—', '—', '-$2,100.00', '—', '—', '-$2,150.00', '—', '—', '-$2,250.00'],
      metodos: [
        { metodo: 'Efectivo', celdas: ['', '', '-$1,200.00', '', '', '-$1,250.00', '', '', '-$1,250.00'] },
        { metodo: 'Transferencia', celdas: ['', '', '-$900.00', '', '', '-$900.00', '', '', '-$1,000.00'] },
      ],
    });
    expect(imp.resultados.total[2]).toBe(dinero(E.dia.efectivo + E.dia.tarjeta + E.dia.transferencia - E.dia.gastos - 210_000));
    expect(imp.caja.filas?.map((f) => f.etiqueta).slice(0, 5)).toEqual(['Saldo inicial', '+ Efectivo cobrado', '– Gastos en efectivo', '– Devoluciones en efectivo', '– Retiro para corte']);
    expect(imp.caja.filas?.[3].valor).toBe('$1,200.00');
    // discriminante: sin reembolsos en efectivo no hay línea
    expect(reporteImprimible(armarReporte(base), meta).caja.filas?.map((f) => f.etiqueta)).not.toContain('– Devoluciones en efectivo');
  });
});

describe('corte por denominación en el PDF (spec 053)', () => {
  const meta = { generadoEl: { fecha: '2026-12-15', hora: '08:12' }, generadoPor: 'super.norte' };
  const caja = entradaF1().efectivoEnCaja as NonNullable<EntradaReporte['efectivoEnCaja']>;
  const filas = (x: Partial<typeof caja>) => reporteImprimible(armarReporte({ ...entradaF1(), efectivoEnCaja: { ...caja, ...x } }), meta).caja.filas ?? [];
  const desglose = { contado: [], retiro: [], retiroRecibe: null, ajuste: [], correccion: [], saldo: [] };

  it('con desglose el faltante o el sobrante es un renglón de la suma; sin desglose las filas y las cifras son las de siempre', () => {
    expect(caja.diferenciaCentavos).toBe(-5_000);
    const antes = filas({});
    expect(antes.map((f) => f.etiqueta)).toEqual(['Saldo inicial', '+ Efectivo cobrado', '– Gastos en efectivo', '– Retiro para corte', 'Saldo a continuar', 'Contado · diferencia', 'Movimientos posteriores (2)']);
    expect(filas({ desglose })).toEqual([...antes.slice(0, 3), { etiqueta: '– Faltante', valor: '$50.00' }, ...antes.slice(3)]);
    expect(filas({ desglose, diferenciaCentavos: 700 })[3]).toEqual({ etiqueta: '+ Sobrante', valor: '$7.00' });
    expect(filas({ desglose, diferenciaCentavos: 0 }).map((f) => f.etiqueta)).toEqual(antes.map((f) => f.etiqueta));
  });

  it('spec 057: la corrección va después del ajuste, y bajo la tabla lo que decía el corte; con un ajuste no dice «al cerrar»', () => {
    const de = (x: Partial<typeof caja>) => reporteImprimible(armarReporte({ ...entradaF1(), efectivoEnCaja: { ...caja, desglose, ...x } }), meta).caja;
    const original = { saldoInicialCentavos: 421_530, diferenciaCentavos: -5_000, saldoAContinuarCentavos: 300_000 };
    const corregida = de({ correcciones: 1, correccionesCentavos: -50_000, saldoAContinuarCentavos: 250_000, original });
    expect(corregida.filas?.find((f) => f.etiqueta === '± Correcciones')).toEqual({ etiqueta: '± Correcciones', valor: '-$500.00' });
    expect(corregida.avisos).toEqual(['Corte corregido. Al cerrar, el saldo a continuar era $3,000.00.']);
    expect(de({ correcciones: 2, correccionesCentavos: 0, ajusteSaldoCentavos: 100, original }).avisos).toEqual(['Corte corregido. Sin la corrección, el saldo a continuar era $3,000.00.']);
    const siguiente = (diferenciaCentavos: number) => de({ original: { ...original, diferenciaCentavos }, saldoInicialCorregido: { montoCentavos: -50_000, cierreFecha: '2026-12-13' } }).avisos;
    expect(siguiente(-5_000)).toEqual(['Cambió por la corrección del dom 13 dic 2026. Al cerrar, el saldo inicial era $4,215.30 y faltaban $50.00.']);
    expect(siguiente(0)[0]).toMatch(/\$4,215\.30 y cuadraba\.$/);
    expect(siguiente(700)[0]).toMatch(/ y sobraban \$7\.00\.$/);
    expect(de({}).avisos).toEqual([]);
  });
});

describe('pagos en línea (spec 020 F2, AC-20)', () => {
  const meta = { generadoEl: { fecha: '2026-12-15', hora: '08:12' }, generadoPor: 'super.norte' };
  const base = entradaF1();
  const enLinea = { fecha: FECHA, metodo: 'en_linea' as const, centavos: 18_000, tickets: 1 };
  const v = armarReporte({ ...base, ingresosPorDia: [...base.ingresosPorDia, enLinea] });
  const sin = armarReporte(base);

  it('aparece solo con tickets (nunca está activo): fila al final, sin gastos, en el pastel y en el total del día', () => {
    expect(sin.metodos).not.toContain('en_linea');
    expect(v.metodos).toEqual([...sin.metodos, 'en_linea']);
    for (const p of ['dia', 'mtd', 'ytd'] as const) {
      expect(v.resultados[p].filas.at(-1)).toEqual({ etiqueta: 'en_linea', valores: [18_000, 0], total: 18_000 });
      expect(v.resultados[p].granTotal).toBe(sin.resultados[p].granTotal + 18_000);
      expect(v.formaDePago[p].segmentos.at(-1)).toMatchObject({ metodo: 'en_linea', centavos: 18_000 });
      expect(v.formaDePago[p].granTotalCentavos).toBe(v.formaDePago[p].segmentos.reduce((s, x) => s + x.centavos, 0));
    }
    const d14 = v.recaudacionDiaria.dias[13];
    expect([d14.enLineaCentavos, d14.totalCentavos]).toEqual([18_000, sin.recaudacionDiaria.dias[13].totalCentavos + 18_000]);
    expect(v.recaudacionDiaria.total.enLineaCentavos).toBe(18_000);
    expect(sin.recaudacionDiaria.total.enLineaCentavos).toBe(0);
  });

  it('PDF: «En línea» en resultados, pastel y una columna más en la recaudación; sin pagos en línea, la tabla de siempre', () => {
    const imp = reporteImprimible(v, meta);
    expect(imp.resultados.filas.at(-1)).toEqual({ metodo: 'En línea', celdas: ['$180.00', '—', '$180.00', '$180.00', '—', '$180.00', '$180.00', '—', '$180.00'] });
    expect(imp.pagos[0].segmentos.at(-1)).toMatchObject({ metodo: 'en_linea', etiqueta: 'En línea', monto: '$180.00' });
    expect(imp.recaudacion.encabezados).toEqual(['DÍA', 'Efectivo', 'Tarjeta', 'Transferencia', 'En línea', 'Total del día', '% del mes']);
    expect(imp.recaudacion.filas[13]).toEqual(['14', '$6,250.00', '$3,600.00', '$4,800.00', '$180.00', '$14,830.00', expect.any(String)]);
    expect(imp.recaudacion.total.slice(0, 6)).toEqual(['Total MTD', '$70,640.00', '$48,390.00', '$62,800.00', '$180.00', '$182,010.00']);
    expect(imp.recaudacion.filas.every((f) => f.length === imp.recaudacion.encabezados.length)).toBe(true);
    const imprimibleSin = reporteImprimible(sin, meta);
    expect(imprimibleSin.recaudacion.encabezados).toEqual(['DÍA', 'Efectivo', 'Tarjeta', 'Transferencia', 'Total del día', '% del mes']);
    expect(imprimibleSin.recaudacion.filas[13]).toHaveLength(6);
  });
});

describe('IVA incluido (spec 044): renglón informativo que no se suma', () => {
  const base = entradaF1();
  const meta = { generadoEl: { fecha: '2026-12-15', hora: '08:12' }, generadoPor: 'super.norte' };
  const sin = armarReporte(base);
  const con = armarReporte({ ...base, ivaPorDia: [{ fecha: `${FECHA.slice(0, 4)}-01-01`, centavos: 1_440 }, { fecha: FECHA, centavos: 8_640 }] });

  it('sale en los 3 periodos y nada más cambia; sin IVA en el año no aparece', () => {
    expect([con.resultados.dia.ivaIncluido, con.resultados.mtd.ivaIncluido, con.resultados.ytd.ivaIncluido]).toEqual([{ centavos: 8_640 }, { centavos: 8_640 }, { centavos: 10_080 }]);
    for (const p of ['dia', 'mtd', 'ytd'] as const) {
      expect('ivaIncluido' in sin.resultados[p]).toBe(false);
      expect({ ...con.resultados[p], ivaIncluido: undefined }).toEqual(sin.resultados[p]);
    }
    expect({ ...con, resultados: null }).toEqual({ ...sin, resultados: null });
    expect(reporteImprimible(con, meta).resultados.ivaIncluido).toEqual(['—', '—', '$86.40', '—', '—', '$86.40', '—', '—', '$100.80']);
    expect(reporteImprimible(sin, meta).resultados.ivaIncluido).toBeNull();
    const nota = 'IVA de los tickets vigentes con factura; puede no coincidir con lo que entró ese día';
    expect([reporteImprimible(con, meta).ingresos.nota.includes(nota), reporteImprimible(sin, meta).ingresos.nota.includes('IVA')]).toEqual([true, false]);
  });
});

describe('cargo por servicio en línea (spec 025, T-1): renglón informativo fuera del granTotal', () => {
  const meta = { generadoEl: { fecha: '2026-12-15', hora: '08:12' }, generadoPor: 'super.norte' };
  const base = entradaF1();
  const enLinea = { fecha: FECHA, metodo: 'en_linea' as const, centavos: 18_000, tickets: 1 };
  const mes = `${FECHA.slice(0, 7)}-01`;
  const anio = `${FECHA.slice(0, 4)}-01-01`;
  const conLinea = { ...base, ingresosPorDia: [...base.ingresosPorDia, enLinea] };
  const v = armarReporte({ ...conLinea, cargoServicioPorDia: [{ fecha: anio, centavos: 1200 }, { fecha: mes, centavos: 600 }, { fecha: FECHA, centavos: 600 }] });
  const sinCargo = armarReporte(conLinea);

  it('DÍA, MTD y YTD llevan su suma; el granTotal, las filas y los pasteles son los mismos que sin el cargo', () => {
    expect([v.resultados.dia.cargoServicio, v.resultados.mtd.cargoServicio, v.resultados.ytd.cargoServicio]).toEqual([{ centavos: 600 }, { centavos: 1200 }, { centavos: 2400 }]);
    for (const p of ['dia', 'mtd', 'ytd'] as const) {
      expect(v.resultados[p].granTotal).toBe(sinCargo.resultados[p].granTotal);
      expect(v.resultados[p].filas).toEqual(sinCargo.resultados[p].filas);
      expect(v.resultados[p].totalesColumna).toEqual(sinCargo.resultados[p].totalesColumna);
      expect(v.formaDePago[p]).toEqual(sinCargo.formaDePago[p]);
    }
    expect(v.recaudacionDiaria).toEqual(sinCargo.recaudacionDiaria);
  });

  it('sin cargos en el año la tabla es la de siempre (sin la clave); con cargos solo fuera del día, el DÍA va en 0', () => {
    for (const p of ['dia', 'mtd', 'ytd'] as const) expect('cargoServicio' in sinCargo.resultados[p]).toBe(false);
    const soloEnero = armarReporte({ ...conLinea, cargoServicioPorDia: [{ fecha: anio, centavos: 600 }] });
    expect(soloEnero.resultados.dia.cargoServicio).toEqual({ centavos: 0 });
  });

  it('PDF: el renglón va con rayas en Ingresos y Gastos y el monto en Neto; sin cargos, nulo', () => {
    expect(reporteImprimible(v, meta).resultados.cargoServicio).toEqual(['—', '—', '$6.00', '—', '—', '$12.00', '—', '—', '$24.00']);
    expect(reporteImprimible(sinCargo, meta).resultados.cargoServicio).toBeNull();
  });
});

describe('armarReporte: reporte completo (spec 037)', () => {
  const E = ESPERADO_F1;
  const r = armarReporte(entradaF1());

  it('R-3: Ingresos del día por folio, su total cuadra con DÍA, productividad y el último día de la recaudación (T-0 §4)', () => {
    const folios = r.ingresosDelDia.tickets.map((t) => t.folio);
    expect(folios).toEqual([...folios].sort((a, b) => a - b));
    expect(r.ingresosDelDia.tickets).toHaveLength(17);
    const total = r.ingresosDelDia.tickets.reduce((s, t) => s + t.totalCentavos, 0);
    expect(r.ingresosDelDia.totalCentavos).toBe(total);
    expect([total, r.resultados.dia.totalesColumna[0], r.formaDePago.dia.granTotalCentavos, r.productividad.totalCentavos, r.recaudacionDiaria.dias.at(-1)?.totalCentavos]).toEqual(Array(5).fill(1_465_000));
    expect(E.dia.efectivo + E.dia.tarjeta + E.dia.transferencia).toBe(total);
  });

  it('R-3: une los meses de los renglones, ordena conceptos y deja los periodos vacíos si el ticket solo trae concepto', () => {
    const base = entradaF1();
    const v = armarReporte({
      ...base,
      ticketsDelDia: [
        { folio: 9, hora: '10:00', titularId: 'a', titularNombre: 'Persona Ficticia', rangos: [{ desde: '2026-12', hasta: '2026-12' }, { desde: '2026-12', hasta: '2027-03' }], conceptos: ['reposicion', 'nuevo_tag'], metodo: 'tarjeta', totalCentavos: 100, ticketCentavos: 100, saldoAplicadoCentavos: 0, sustituyeFolio: null, anulado: false },
        { folio: 3, hora: '09:00', titularId: 'b', titularNombre: 'Otra Persona', rangos: [], conceptos: ['porta_tag'], metodo: 'efectivo', totalCentavos: 50, ticketCentavos: 50, saldoAplicadoCentavos: 0, sustituyeFolio: null, anulado: false },
      ],
    });
    expect(v.ingresosDelDia.tickets).toEqual([
      { folio: 3, hora: '09:00', titularNombre: 'Otra Persona', periodos: [], conceptos: ['porta_tag'], metodo: 'efectivo', totalCentavos: 50, ticketCentavos: 50, saldoAplicadoCentavos: 0, sustituyeFolio: null, anulado: false },
      { folio: 9, hora: '10:00', titularNombre: 'Persona Ficticia', periodos: [{ desde: '2026-12', hasta: '2027-03' }], conceptos: ['nuevo_tag', 'reposicion'], metodo: 'tarjeta', totalCentavos: 100, ticketCentavos: 100, saldoAplicadoCentavos: 0, sustituyeFolio: null, anulado: false },
    ]);
    expect(v.ingresosDelDia.totalCentavos).toBe(150);
  });

  it('R-4: gasto diario del 1 al día del reporte; su total es el mes en gastosYtdPorMes y el neto MTD; % nulo si el mes va en 0', () => {
    expect(r.gastoDiario.dias).toHaveLength(14);
    expect(r.gastoDiario.dias.every((d, i) => d.dia === i + 1 && d.fecha === `2026-12-${String(i + 1).padStart(2, '0')}`)).toBe(true);
    expect(r.gastoDiario.totalCentavos).toBe(E.mtd.gastos);
    expect(r.gastoDiario.totalCentavos).toBe(-r.resultados.mtd.totalesColumna[1]);
    expect(r.gastoDiario.totalCentavos).toBe(r.gastosYtdPorMes.meses.find((m) => m.mes === '2026-12')?.centavos);
    expect(r.gastoDiario.dias.reduce((s, d) => s + d.centavos, 0)).toBe(r.gastoDiario.totalCentavos);
    expect(r.gastoDiario.dias[13]).toMatchObject({ centavos: E.dia.gastos, porcentajeDecimas: Math.round((E.dia.gastos * 1000) / E.mtd.gastos) });
    const vacio = armarReporte({ ...entradaF1(), gastosPorDia: [] });
    expect(vacio.gastoDiario.dias.every((d) => d.centavos === 0 && d.porcentajeDecimas === null)).toBe(true);
  });

  it('R-5: ajustes por fecha y hora del ajuste (dos del mismo minuto por su instante), sin el campo interno', () => {
    const a = (tipo: 'ticket_anulado' | 'gasto_cancelado' | 'saldo_ajustado', instante: string, hora: string, folio: number | null, anterior: number, nuevo: number) => ({
      tipo, folio, fechaOperacion: '2026-12-10', fechaAjuste: instante.slice(0, 10), horaAjuste: hora, anteriorCentavos: anterior, nuevoCentavos: nuevo, diferenciaCentavos: nuevo - anterior, motivo: 'Prueba', instante,
    });
    const v = armarReporte({
      ...entradaF1(),
      ajustes: [
        a('saldo_ajustado', '2026-12-12T16:00:30.000000', '10:00', null, 1_000, 1_500),
        a('ticket_anulado', '2026-12-12T16:00:10.000000', '10:00', 77, 60_000, 0),
        a('gasto_cancelado', '2026-12-11T20:00:00.000000', '14:00', 5, 900, 0),
        a('saldo_ajustado', '2026-12-12T16:00:50.000000', '10:00', null, 1_500, 1_800),
      ],
    });
    expect(v.ajustes.map((x) => [x.tipo, x.folio, x.anteriorCentavos, x.nuevoCentavos, x.diferenciaCentavos])).toEqual([
      ['gasto_cancelado', 5, 900, 0, -900],
      ['ticket_anulado', 77, 60_000, 0, -60_000],
      ['saldo_ajustado', null, 1_000, 1_500, 500],
      ['saldo_ajustado', null, 1_500, 1_800, 300],
    ]);
    expect(Object.keys(v.ajustes[0])).not.toContain('instante');
    expect(armarReporte(entradaF1()).ajustes).toEqual([]);
  });

  it('productividad: las horas vacías y el denominador (spec 037, sustituye D-11) viajan en el DTO', () => {
    expect(r.productividad).toMatchObject({ ticketsEnCaja: 17, horasDeReloj: 10, primeraHora: 8, ultimaHora: 17, ticketsPorHoraDecimas: 17, horasConActividad: 7, clientesAtendidos: 15 });
    expect(r.productividad.horas.find((h) => h.hora === 8)).toMatchObject({ tickets: 2, clientes: 2 });
    expect(r.productividad.horas.find((h) => h.hora === 9)).toMatchObject({ tickets: 3, clientes: 3 });
  });
});

describe('reporteImprimible: reporte completo (spec 037)', () => {
  const META = { generadoEl: { fecha: '2026-12-15', hora: '08:12' }, generadoPor: 'super.norte' };

  it('textoMeses: tramos, conceptos y los dos juntos («dic 2026 · TAG nuevo»); sin nada, raya', () => {
    const p = (desde: string, hasta: string) => ({ desde, hasta });
    expect(textoMeses({ periodos: [p('2027-01', '2027-01')], conceptos: [] })).toBe('ene 2027');
    expect(textoMeses({ periodos: [p('2027-01', '2027-06')], conceptos: [] })).toBe('ene a jun 2027');
    expect(textoMeses({ periodos: [p('2026-12', '2027-03')], conceptos: [] })).toBe('dic 2026 a mar 2027');
    expect(textoMeses({ periodos: [p('2026-10', '2026-10'), p('2026-12', '2026-12')], conceptos: [] })).toBe('oct 2026, dic 2026');
    expect(textoMeses({ periodos: [p('2026-12', '2026-12')], conceptos: ['nuevo_tag'] })).toBe('dic 2026 · TAG nuevo');
    expect(textoMeses({ periodos: [p('2026-12', '2027-01')], conceptos: ['nuevo_tag', 'reposicion'] })).toBe('dic 2026 a ene 2027 · TAG nuevo · Reposición');
    expect(textoMeses({ periodos: [], conceptos: ['porta_tag'] })).toBe('Porta TAG');
    expect(textoMeses({ periodos: [], conceptos: [] })).toBe('—');
  });

  it('R-2: horas con las vacías en gris, total con los clientes del día (no la suma) y productividad con horas de reloj', () => {
    const imp = reporteImprimible(armarReporte(entradaF1()), META);
    expect(imp.horas.filas).toHaveLength(10);
    expect(imp.horas.filas.filter((f) => f.vacia).map((f) => f.celdas[0])).toEqual(['12:00–12:59', '14:00–14:59', '15:00–15:59']);
    expect(imp.horas.filas[0].celdas).toEqual(['08:00–08:59', '2', '2', '$1,850.00']);
    expect(imp.horas.total).toEqual(['Total del día', '15', '17', '$14,650.00']);
    expect(imp.productividad.encabezados).toEqual(['Clientes atendidos', 'Tickets', 'Horas, de la primera a la última', 'Tickets por hora', 'Ticket promedio']);
    expect(imp.productividad.nota).toContain('tickets cobrados en caja ÷ horas de reloj de la primera a la última con cobros en caja');
  });

  it('R-3/R-5/R-6: ingresos con su total, ajustes marcados «Hecho este día», y reembolsos con folios', () => {
    const e = entradaF1();
    const imp = reporteImprimible(
      armarReporte({
        ...e,
        ticketsDelDia: [{ ...e.ticketsDelDia[0], rangos: [{ desde: '2026-12', hasta: '2026-12' }], conceptos: ['nuevo_tag'] }],
        ajustes: [
          { tipo: 'ticket_anulado', folio: 1204, fechaOperacion: '2026-12-02', fechaAjuste: '2026-12-14', horaAjuste: '10:12', anteriorCentavos: 87_500, nuevoCentavos: 0, diferenciaCentavos: -87_500, motivo: 'Cobro doble.', instante: '2026-12-14T16:12:00.000000' },
          { tipo: 'saldo_ajustado', folio: null, fechaOperacion: '2026-12-09', fechaAjuste: '2026-12-10', horaAjuste: '08:31', anteriorCentavos: 100, nuevoCentavos: 5_100, diferenciaCentavos: 5_000, motivo: null, instante: '2026-12-10T14:31:00.000000' },
        ],
        reembolsosDelDia: [{ id: 'r', tipo: 'suspension', en: '2026-12-14T20:10:00.000Z', hora: '14:10', concepto: 'Suspensión de la casa NOR-A-101', titularNombre: null, autorizoPor: { id: 's', nombre: 'super.norte' }, metodo: 'transferencia', montoCentavos: 43_750, ticketFolios: [10, 12], ticketFecha: null }],
      }),
      META,
    );
    expect(imp.ingresos.filas).toEqual([[String(e.ticketsDelDia[0].folio), e.ticketsDelDia[0].hora, e.ticketsDelDia[0].titularNombre, 'dic 2026 · TAG nuevo', 'Efectivo', '$1,000.00']]);
    expect(imp.ingresos.total).toEqual(['Total del día · 1 ticket', '$1,000.00']);
    expect(imp.ajustes.titulo).toBe('Ajustes y cancelaciones del mes · dic 2026');
    expect(imp.ajustes.filas).toEqual([
      ['Saldo del corte', 'Ajustado', '9 dic 2026', '10 dic 2026, 08:31', '$1.00', '$51.00', '+$50.00', '—'],
      ['Ticket 1204', 'Anulado', '2 dic 2026', '14 dic 2026, 10:12', '$875.00', '$0.00', '-$875.00', 'Hecho este día. Cobro doble.'],
    ]);
    expect(imp.reembolsos).toEqual([['14:10', 'Suspensión de la casa NOR-A-101', 'super.norte', '10, 12', 'Transferencia', '$437.50']]);
    expect(reporteImprimible(armarReporte(entradaF1()), META).reembolsos).toEqual([]);
  });

  it('R-1/R-4: gráficas con rótulo y pie, nulas si el mes va sin cobros o sin gastos; días del mes del reporte', () => {
    const imp = reporteImprimible(armarReporte(entradaF1()), META);
    const g = imp.recaudacion.grafica?.datos;
    expect([g?.hoy, g?.diasDelMes, g?.dias.length]).toEqual([14, 31, 14]);
    expect(g?.dias[13]).toMatchObject({ dia: 14, rotulo: '$14,650.00', pie: '8.1', segmentos: [{ metodo: 'efectivo', centavos: 625_000 }, { metodo: 'tarjeta', centavos: 360_000 }, { metodo: 'transferencia', centavos: 480_000 }] });
    expect(imp.recaudacion.grafica?.metodos.map((m) => m.etiqueta)).toEqual(['Efectivo', 'Tarjeta', 'Transferencia']);
    expect(imp.gastoDiario.grafica?.dias[13]).toMatchObject({ rotulo: '7.2 %', pie: '' });
    const feb = reporteImprimible(armarReporte({ ...entradaF1(), fecha: '2026-02-10', ingresosPorDia: [{ fecha: '2026-02-03', metodo: 'efectivo', centavos: 5_000, tickets: 1 }] }), META);
    expect([feb.recaudacion.grafica?.datos.diasDelMes, feb.recaudacion.grafica?.datos.hoy]).toEqual([28, 10]);
    const vacio = reporteImprimible(armarReporte({ ...entradaF1(), ingresosPorDia: [], gastosPorDia: [] }), META);
    expect([vacio.recaudacion.grafica, vacio.gastoDiario.grafica]).toEqual([null, null]);
  });
});


describe('notas del PDF que dicen lo mismo que la pantalla (spec 037)', () => {
  const META = { generadoEl: { fecha: '2026-12-15', hora: '08:12' }, generadoPor: 'super.norte' };
  const CARGO = 'Aparte se cobraron $45.00 de cargo por servicio en línea; no es ingreso de la privada.';

  it('sin pagos en línea ni cargo: la nota de productividad no trae el reparto y la de ingresos es solo la de siempre', () => {
    const imp = reporteImprimible(armarReporte(entradaF1()), META);
    expect(imp.productividad.nota).not.toContain('Ese día hubo');
    expect(imp.ingresos.nota).toBe('Cada ticket cuenta lo que entró ese día. Lo que venía de un ticket anulado no se suma otra vez.');
  });

  it('con pagos en línea: la nota dice cuántos tickets fueron en caja y cuántos en línea (texto de la web)', () => {
    const imp = reporteImprimible(armarReporte(entradaPesada()), META);
    expect(imp.productividad.nota).toBe(
      'Tickets por hora = tickets cobrados en caja ÷ horas de reloj de la primera a la última con cobros en caja, aunque alguna esté vacía; los pagos en línea no cuentan. Ese día hubo 200 tickets en caja y 3 en línea. Cliente atendido = titular distinto con un ticket vigente.',
    );
  });

  it('un solo ticket en caja: «1 ticket» en singular', () => {
    const e = entradaPesada();
    const unoEnCaja = { ...e, ticketsDelDia: [...e.ticketsDelDia.filter((t) => t.metodo !== 'en_linea').slice(0, 1), ...e.ticketsDelDia.filter((t) => t.metodo === 'en_linea').slice(0, 2)] };
    expect(reporteImprimible(armarReporte(unoEnCaja), META).productividad.nota).toContain('Ese día hubo 1 ticket en caja y 2 en línea.');
  });

  it('con cargo por servicio del día mayor que 0: la frase va bajo Ingresos del día con el monto; con 0 o sin dato, no sale', () => {
    const e = entradaPesada();
    const con = reporteImprimible(armarReporte({ ...e, cargoServicioPorDia: [{ fecha: e.fecha, centavos: 4500 }] }), META);
    expect(con.ingresos.nota).toBe(`Cada ticket cuenta lo que entró ese día. Lo que venía de un ticket anulado no se suma otra vez. ${CARGO}`);
    for (const cargoServicioPorDia of [undefined, [], [{ fecha: e.fecha, centavos: 0 }], [{ fecha: '2026-12-01', centavos: 900 }]]) {
      const sin = reporteImprimible(armarReporte({ ...e, cargoServicioPorDia }), META);
      expect(sin.ingresos.nota).not.toContain('Aparte se cobraron');
    }
  });

  it('la nota de Ajustes dice «hasta el día del reporte» y manda los reembolsos a su bloque', () => {
    expect(NOTA_AJUSTES).toBe('Salen los ajustes hechos en el mes y los de operaciones del mes, hasta el día del reporte. Las devoluciones van en Devoluciones del día.');
  });
});
