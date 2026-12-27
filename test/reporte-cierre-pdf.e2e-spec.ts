import PDFDocument from 'pdfkit';
import { entradaF1 } from './escenarios/reporte-f1';
import { entradaNormal, entradaPesada, entradaVacia, ticketsSinteticos } from './escenarios/reporte-completo';
import { paginasPdf, type PaginaPdf } from './pdf-paginas';
import { armarReporte, type EntradaReporte } from '../src/modulos/reportes/armar';
import type { GastoDelDiaDto } from '../src/modulos/reportes/reportes.dto';
import { ALTO_UTIL, bloquesDelReporte, componer, MARGEN, nuevoDocumento, planDe, renderizarReporte, type BloquePdf } from '../src/modulos/reportes/pdf/renderizador';
import { reporteImprimible, type ReporteImprimible } from '../src/modulos/reportes/pdf/reporte-imprimible';

/**
 * Invariantes de paginación del PDF del reporte de cierre (spec 012, AC-7, D-12, 04-reporte-pdf.md "Pruebas"): no la distribución de
 * los frames. No usa la base; va con la integración porque pdfkit (fontkit ESM) solo carga con `--experimental-vm-modules`.
 */

const META = { generadoEl: { fecha: '2026-12-15', hora: '08:12' }, generadoPor: 'super.norte' };
const imprimible = (e: EntradaReporte): ReporteImprimible => reporteImprimible(armarReporte(e), META);

function gastos(n: number, largo: boolean): GastoDelDiaDto[] {
  return Array.from({ length: n }, (_, i) => ({
    folio: i + 1,
    hora: `${String(8 + (i % 12)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}`,
    concepto: largo ? `Compra ${i + 1} de material de mantenimiento para las áreas comunes, la caseta y el jardín de la privada, con su factura`.slice(0, 120) : `Gasto ${i + 1}`,
    autorizo: largo ? 'Administración general de la privada y comité de vecinos (autorización por escrito)' : i % 2 ? null : 'Administración',
    registradoPor: { id: 'u', nombre: 'caja.norte' },
    estado: i % 7 === 3 ? ('cancelado' as const) : ('registrado' as const),
    montoCentavos: 1_000 + i * 37,
  }));
}

/** Los 3 casos de AC-7 más el día F1 del diseño. */
const CASOS: [string, EntradaReporte][] = [
  ['día vacío (0 gastos, sin cierre ni cobros)', { ...entradaF1({ cerrado: false }), ingresosPorDia: [], gastosPorDia: [], ticketsDelDia: [], gastosDelDia: [], datosDesde: null }],
  ['día F1 del diseño', entradaF1()],
  ['31 días y 31 gastos', { ...entradaF1({ fecha: '2026-12-31' }), hoy: '2026-12-31', gastosDelDia: gastos(31, false) }],
  ['500 gastos con conceptos de 2 líneas', { ...entradaF1(), gastosDelDia: gastos(500, true) }],
  // Spec 020 F2 (AC-20): con pagos en línea la recaudación diaria lleva una columna más y las tablas y los pasteles una fila más.
  ['31 días con pagos en línea', { ...entradaF1({ fecha: '2026-12-31' }), hoy: '2026-12-31', ingresosPorDia: [...entradaF1({ fecha: '2026-12-31' }).ingresosPorDia, { fecha: '2026-12-31', metodo: 'en_linea', centavos: 18_000, tickets: 1 }, { fecha: '2026-12-02', metodo: 'en_linea', centavos: 9_000, tickets: 1 }] }],
  // Spec 037: los tres escenarios del reporte completo y un día de 400 tickets con 40 ajustes (todo sintético).
  ['037 día vacío', entradaVacia()],
  ['037 día normal (meses, ajustes y reembolso)', entradaNormal()],
  ['037 día pesado (31 días, 200 tickets, motivo de 300 caracteres)', entradaPesada()],
  [
    '037 400 tickets y 40 ajustes',
    {
      ...entradaPesada(),
      ticketsDelDia: ticketsSinteticos(400, 5000, 7, 21, [[2, 10]], 11),
      ajustes: Array.from({ length: 40 }, (_, i) => ({ ...entradaPesada().ajustes[i % 5], folio: 3000 + i, instante: `2026-12-${String(1 + (i % 28)).padStart(2, '0')}T16:00:${String(i).padStart(2, '0')}.000000`, fechaAjuste: `2026-12-${String(1 + (i % 28)).padStart(2, '0')}` })),
    },
  ],
];

const TITULOS = /^(Resultados: ingresos, gastos y neto|Forma de pago|Efectivo en caja.*|Productividad del día|Productividad hora por hora|Recaudación por día y forma de pago · .*|Recaudación diaria MTD · .*|Gasto diario del mes · .*|Gastos YTD por mes · .*|Ingresos del día|Gastos del día|Devoluciones del día|Ajustes y cancelaciones del mes · .*)( \(continúa\))?$/;
const ENCABEZADOS = new Set(['Método', 'Ingresos', 'Gastos', 'Neto', 'DÍA', 'MTD', 'YTD', 'Efectivo', 'Tarjeta', 'Transferencia', 'En línea', 'Total del día', '% del mes', 'Mes', 'Gasto', '% del año', 'Folio', 'Hora', 'Concepto', 'Autorizó', 'Registró', 'Estado', 'Monto', 'Monto', '%', 'Clientes', 'Tickets', 'Cobrado', 'Día', 'Titular', 'Meses', 'Forma de pago', 'Importe', 'Aprobó', 'Método', 'Operación', 'Tipo', 'Motivo', 'Diferencia']);
const esPie = (texto: string) => texto.startsWith('Reporte de cierre · ') || /^Página \d+ de \d+$/.test(texto);
const contenido = (p: PaginaPdf) => p.lineas.filter((l) => !esPie(l.texto));

describe('renderizador del reporte de cierre: invariantes de paginación (AC-7, R-8)', () => {
  describe.each(CASOS)('%s', (_, entrada) => {
    let paginas: PaginaPdf[];
    let pdf: Buffer;
    beforeAll(async () => {
      pdf = await renderizarReporte(imprimible(entrada));
      paginas = paginasPdf(pdf);
    });

    it('el plan no trae ningún desborda y el PDF tiene tantas páginas como el plan', () => {
      const doc = new PDFDocument({ size: 'A4', layout: 'landscape' });
      const plan = planDe(bloquesDelReporte(doc, imprimible(entrada)));
      expect(plan.flatMap((p) => p.elementos).filter((c) => c.desborda)).toEqual([]);
      expect(paginas).toHaveLength(plan.length);
      expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    });

    it('ninguna página está en blanco ni es solo el pie; "Página n de m" coincide con el total', () => {
      paginas.forEach((p, i) => {
        expect(contenido(p).length).toBeGreaterThan(0);
        expect(p.lineas.filter((l) => /^Página \d+ de \d+$/.test(l.texto)).map((l) => l.texto)).toEqual([`Página ${i + 1} de ${paginas.length}`]);
        expect(p.texto).toContain('Reporte de cierre · Demo Norte · ');
      });
    });

    it('nada se dibuja dentro del margen inferior (el pie queda libre)', () => {
      for (const p of paginas) expect(Math.max(...contenido(p).map((l) => l.y))).toBeLessThanOrEqual(MARGEN.arriba + ALTO_UTIL);
    });

    it('la última línea antes del pie no es un título de bloque ni un encabezado de tabla', () => {
      for (const p of paginas) {
        const lineas = contenido(p);
        const fondo = Math.max(...lineas.map((l) => l.y));
        const ultimas = lineas.filter((l) => l.y > fondo - 0.5);
        expect(ultimas.some((l) => TITULOS.test(l.texto))).toBe(false);
        expect(ultimas.every((l) => ENCABEZADOS.has(l.texto))).toBe(false);
      }
    });

    it('Total MTD y Total del día (sin cancelados) nunca son la única fila de su tabla en una página', () => {
      const filasAntes = (p: PaginaPdf, total: string, encabezado: string, esFila: (t: string) => boolean) => {
        const yTotal = p.lineas.find((l) => l.texto === total)?.y as number;
        const yEnc = Math.max(...p.lineas.filter((l) => l.texto === encabezado && l.y < yTotal).map((l) => l.y));
        return p.lineas.filter((l) => l.y > yEnc && l.y < yTotal && esFila(l.texto)).length;
      };
      const conMtd = paginas.filter((p) => p.lineas.some((l) => l.texto === 'Total MTD'));
      expect(conMtd).toHaveLength(1);
      expect(filasAntes(conMtd[0], 'Total MTD', 'DÍA', (t) => /^\d{1,2}$/.test(t))).toBeGreaterThanOrEqual(1);
      const conGastos = paginas.filter((p) => p.lineas.some((l) => l.texto === 'Total del día (sin cancelados)'));
      if (entrada.gastosDelDia.length === 0) {
        expect(conGastos).toHaveLength(0);
        expect(paginas.some((p) => p.texto.includes('Sin gastos registrados este día.'))).toBe(true);
      } else {
        expect(conGastos).toHaveLength(1);
        expect(filasAntes(conGastos[0], 'Total del día (sin cancelados)', 'Folio', (t) => t === 'Registrado' || t === 'Cancelado')).toBeGreaterThanOrEqual(1);
      }
    });

    it('"(continúa)" solo aparece arriba de una página que sigue una tabla empezada antes', () => {
      paginas.forEach((p, i) => {
        for (const l of p.lineas.filter((x) => x.texto.endsWith(' (continúa)'))) {
          const base = l.texto.replace(' (continúa)', '');
          expect(paginas.slice(0, i).some((q) => q.lineas.some((x) => x.texto === base))).toBe(true);
          expect(Math.min(...contenido(p).map((x) => x.y))).toBe(l.y);
        }
      });
    });
  });

  it('500 gastos: la tabla se parte por fila y repite título y encabezado en cada página', async () => {
    const paginas = paginasPdf(await renderizarReporte(imprimible(CASOS[3][1])));
    const conGastos = paginas.filter((p) => p.lineas.some((l) => l.texto.startsWith('Gastos del día')));
    expect(conGastos.length).toBeGreaterThan(10);
    for (const p of conGastos.slice(1)) {
      expect(p.lineas.some((l) => l.texto === 'Gastos del día (continúa)')).toBe(true);
      expect(p.lineas.some((l) => l.texto === 'Folio')).toBe(true);
    }
    // Los textos largos no invaden la columna siguiente: se cortan con "…".
    expect(paginas.some((p) => p.lineas.some((l) => l.texto.endsWith('…')))).toBe(true);
  });

  it('día vacío: pasteles "Sin cobros", ceros en productividad, "Día sin cerrar" y rayas en %', async () => {
    const texto = paginasPdf(await renderizarReporte(imprimible(CASOS[0][1]))).map((p) => p.texto).join('\n');
    // Los tres pasteles; «Sin cobros en el mes.» (spec 037) es la línea de la gráfica vacía, no un pastel.
    expect(texto.match(/^Sin cobros$/gm)).toHaveLength(3);
    expect(texto).toContain('Sin cobros en el mes.');
    expect(texto).toContain('Día sin cerrar');
    expect(texto).toContain('Día sin cerrar: el efectivo en caja aparece cuando se cierre el día.');
    expect(texto).toContain('0.0');
  });

  it('AC-5/AC-6: cifras F1 con un decimal en % y promedios, y la columna DÍA centrada en encabezado, celdas y total', async () => {
    const paginas = paginasPdf(await renderizarReporte(imprimible(CASOS[1][1])));
    const texto = paginas.map((p) => p.texto).join('\n');
    for (const t of ['42.7 %', '24.6 %', '32.8 %', '100.0 %', '$14,650.00', '$181,830.00', '$576,000.00', '1.7', '$861.76', '38.9 %', '$8,689.80 · Faltan $50.00', '+$45.50', 'Efectivo en caja · al cierre, 21:03', 'Día cerrado por super.norte · 14 dic 2026, 21:03']) {
      expect([t, texto.includes(t)]).toEqual([t, true]);
    }
    expect(texto).toContain('Los porcentajes se redondean por separado; su suma puede dar 99.9 % o 100.1 %.');
    // B2, B4, B5 y, desde la spec 037, la nota del gasto diario («No incluye los gastos cancelados. Los porcentajes…»).
    expect(texto.match(/Los porcentajes se redondean por separado/g)).toHaveLength(4);

    const doc = new PDFDocument();
    const centro = (texto: string, negrita: boolean) => {
      // Spec 037: «1» y «14» también son los días de la gráfica y de la tabla del gasto; aquí importa la tabla de recaudación diaria
      // (su encabezado «DÍA» y su «Total MTD»), así que se busca bajo «DÍA» en la página del «Total MTD».
      const pagina = paginas.find((p) => p.lineas.some((x) => x.texto === 'Total MTD')) as PaginaPdf;
      const yDia = (pagina.lineas.find((x) => x.texto === 'DÍA') as { y: number }).y;
      const l = pagina.lineas.find((x) => x.texto === texto && x.x < MARGEN.izquierda + 60 && x.y >= yDia) as { x: number };
      return l.x + doc.font(negrita ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.5).widthOfString(texto) / 2;
    };
    const columnaDia = MARGEN.izquierda + 30;
    for (const [t, negrita] of [['DÍA', true], ['1', false], ['14', true], ['Total MTD', true]] as const) expect(Math.abs(centro(t, negrita) - columnaDia)).toBeLessThan(0.5);
  });

  it('spec 020 F2 (AC-20): «En línea» en resultados, pastel y recaudación diaria con su total; sin pagos en línea no aparece', async () => {
    const lineas = paginasPdf(await renderizarReporte(imprimible(CASOS[4][1]))).flatMap((p) => p.lineas);
    expect(lineas.filter((l) => l.texto === 'En línea').length).toBeGreaterThanOrEqual(3); // fila de resultados, leyenda y encabezado
    expect(lineas.some((l) => l.texto === '$270.00')).toBe(true); // total MTD de la columna En línea
    const sin = paginasPdf(await renderizarReporte(imprimible(CASOS[1][1]))).map((p) => p.texto).join('\n');
    expect(sin).not.toContain('En línea');
  });

  it('D-12: si un bloque no cabe ni en una página vacía, el renderizador falla en lugar de dibujar encima del pie', () => {
    const doc = nuevoDocumento('prueba');
    const dibujar = jest.fn();
    const gigante: BloquePdf = { elemento: { tipo: 'bloque', id: 'gigante', alto: ALTO_UTIL + 1 }, dibujar };
    expect(() => componer(doc, [gigante], 'pie')).toThrow(/gigante desborda/);
    expect(dibujar).not.toHaveBeenCalled();
    // Una fila de tabla más alta que la página también.
    const fila: BloquePdf = { elemento: { tipo: 'tabla', id: 'fila', altoEncabezado: 20, altosFilas: [10, ALTO_UTIL] }, dibujar };
    expect(() => componer(nuevoDocumento('prueba'), [fila], 'pie')).toThrow(/fila desborda/);
  });
});
