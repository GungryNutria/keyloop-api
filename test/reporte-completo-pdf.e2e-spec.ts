import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import PDFDocument from 'pdfkit';
import { ajustesPesados, entradaNormal, entradaPesada, entradaVacia, MOTIVO_300 } from './escenarios/reporte-completo';
import { paginasPdf, type PaginaPdf } from './pdf-paginas';
import { armarReporte, type EntradaReporte } from '../src/modulos/reportes/armar';
import { arribaNecesario } from '../src/modulos/reportes/pdf/graficas';
import { MARGEN, renderizarReporte } from '../src/modulos/reportes/pdf/renderizador';
import { reporteImprimible } from '../src/modulos/reportes/pdf/reporte-imprimible';

/**
 * Spec 037 (T-2b, AC-8, AC-5, AC-10): el PDF del reporte completo con los tres escenarios sintéticos (vacío, normal y pesado). Con
 * `PDF_SALIDA=<carpeta>` deja los PDF ahí para convertirlos a imagen y revisarlos contra los mockups (`docs/diseno/037`). No usa la base; va
 * con la integración porque pdfkit (fontkit ESM) solo carga con `--experimental-vm-modules`. Las invariantes de paginación de estos mismos
 * escenarios (sin `desborda`, páginas en blanco, encabezados huérfanos ni margen inferior) están en `reporte-cierre-pdf.e2e-spec.ts`.
 */

const META = { generadoEl: { fecha: '2026-12-31', hora: '21:10' }, generadoPor: 'super.norte' };
const generar = async (nombre: string, e: EntradaReporte): Promise<PaginaPdf[]> => {
  const pdf = await renderizarReporte(reporteImprimible(armarReporte(e), META));
  if (process.env.PDF_SALIDA) {
    mkdirSync(process.env.PDF_SALIDA, { recursive: true });
    writeFileSync(join(process.env.PDF_SALIDA, `${nombre}.pdf`), pdf);
  }
  return paginasPdf(pdf);
};
const texto = (ps: PaginaPdf[]) => ps.map((p) => p.texto).join(' ').replace(/\s+/g, ' ');
const lineas = (ps: PaginaPdf[]) => ps.flatMap((p) => p.lineas.map((l) => l.texto));

const ORDEN = [
  'Resultados: ingresos, gastos y neto', 'Forma de pago', 'Productividad del día', 'Productividad hora por hora', 'Recaudación por día y forma de pago · dic 2026',
  'Recaudación diaria MTD · dic 2026', 'Gasto diario del mes · dic 2026', 'Gastos YTD por mes · 2026', 'Ingresos del día', 'Gastos del día', 'Devoluciones del día',
  'Ajustes y cancelaciones del mes · dic 2026',
];

describe('PDF del reporte completo (spec 037)', () => {
  it('día vacío: cada lista vacía lleva su título y una línea; sin reembolsos no sale su bloque (R-6)', async () => {
    const ps = await generar('vacio', entradaVacia());
    const l = lineas(ps);
    expect(l.filter((t) => t === 'Sin tickets este día.')).toHaveLength(2); // productividad hora por hora e ingresos
    for (const t of ['Sin cobros en el mes.', 'Sin gastos en el mes.', 'Sin gastos registrados este día.', 'Sin ajustes ni cancelaciones en el mes.']) expect([t, l.includes(t)]).toEqual([t, true]);
    expect(l.some((t) => t.startsWith('Devoluciones del día'))).toBe(false);
    expect(l.some((t) => t.endsWith('…'))).toBe(false);
  });

  it('día normal: hay Devoluciones del día (R-6) y el ajuste hecho el día del reporte lo dice con texto', async () => {
    const ps = await generar('normal', entradaNormal());
    const l = lineas(ps);
    expect(l).toContain('Devoluciones del día');
    expect(l).toContain('Solo el efectivo resta del esperado en caja. La devolución a la tarjeta no sale aquí.');
    expect(l.some((t) => t.startsWith('Hecho este día. Aparecieron $50.00'))).toBe(true);
    expect(l).toContain('Total del día · 17 tickets');
  });

  describe('día pesado: 31 días, 200 tickets más 3 pagos en línea y motivo de 300 caracteres', () => {
    const e = entradaPesada();
    let ps: PaginaPdf[];
    beforeAll(async () => {
      ps = await generar('pesado', e);
    });

    it('los bloques salen en el orden de los mockups y la gráfica va antes de la tabla de recaudación (R-1)', () => {
      const l = lineas(ps);
      const posiciones = ORDEN.map((t) => l.findIndex((x) => x === t || x === `${t} (continúa)`));
      expect(posiciones.filter((p) => p < 0)).toEqual([]);
      expect(posiciones).toEqual([...posiciones].sort((a, b) => a - b));
    });

    it('el texto extraído trae todos los folios, el total del día y la nota de los anulados (AC-8)', () => {
      const l = new Set(lineas(ps));
      const faltan = e.ticketsDelDia.map((t) => String(t.folio)).filter((f) => !l.has(f));
      expect(faltan).toEqual([]);
      expect(l.has('Total del día · 203 tickets')).toBe(true);
      expect(l.has('Cada ticket cuenta lo que entró ese día. Lo que venía de un ticket anulado no se suma otra vez.')).toBe(true);
    });

    it('el motivo de 300 caracteres sale completo, sin «…», y tabla y gráficas no desbordan', () => {
      expect(MOTIVO_300).toHaveLength(300);
      const pagina = ps.find((p) => p.lineas.some((l) => l.texto === 'Motivo')) as PaginaPdf;
      const columnaMotivo = pagina.lineas.filter((l) => l.x > MARGEN.izquierda + 486 && l.texto !== 'Motivo').sort((a, b) => a.y - b.y);
      // pdfkit deja el espacio al final de cada línea cortada: se compara con los espacios normalizados.
      expect(columnaMotivo.map((l) => l.texto).join(' ').replace(/\s+/g, ' ')).toContain(MOTIVO_300);
      expect(ps.flatMap((p) => p.lineas).some((l) => l.texto.endsWith('…'))).toBe(false);
      expect(ajustesPesados()).toHaveLength(5);
    });

    it('«Meses»: une los tramos y muestra el concepto junto a ellos («… · TAG nuevo»)', () => {
      const l = lineas(ps);
      expect(l.some((t) => /^ene a dic 2027 · TAG nuevo$/.test(t) || /^dic 2026 a ene 2027 · TAG nuevo$/.test(t) || /^ene a jun 2027 · TAG nuevo$/.test(t) || /^ene 2027 · TAG nuevo$/.test(t))).toBe(true);
      expect(l).toContain('oct 2026, dic 2026');
      expect(l).toContain('Porta TAG');
      expect(l).toContain('TAG nuevo');
    });

    it('las etiquetas de los 31 días no se encimen en ninguna de las dos gráficas', () => {
      const doc = new PDFDocument();
      const ancho = (t: string) => doc.font('Helvetica-Bold').fontSize(8).widthOfString(t);
      const ejes = ps.flatMap((p) => {
        const dias = p.lineas.filter((l) => /^\d{1,2}$/.test(l.texto) && Number(l.texto) <= 31);
        const porY = new Map<number, typeof dias>();
        for (const d of dias) porY.set(d.y, [...(porY.get(d.y) ?? []), d]);
        return [...porY.values()].filter((f) => f.length === 31);
      });
      // La gráfica de recaudación y la de gasto: dos ejes de 31 etiquetas (el resto de las tablas no tiene 31 números en una misma línea).
      expect(ejes).toHaveLength(2);
      for (const eje of ejes) {
        const xs = [...eje].sort((a, b) => a.x - b.x);
        xs.slice(1).forEach((d, i) => expect(d.x - xs[i].x).toBeGreaterThanOrEqual(ancho(xs[i].texto) + 3));
      }
    });
  });

  it('notas que dicen lo mismo que la pantalla: reparto caja/en línea y cargo por servicio, con y sin el dato, y la paginación sigue bien', async () => {
    const e = entradaPesada();
    const sin = texto(await generar('pesado-sin-cargo', e));
    expect(sin).toContain('Ese día hubo 200 tickets en caja y 3 en línea.');
    expect(sin).not.toContain('Aparte se cobraron');
    const conCargo = await generar('pesado-con-cargo', { ...e, cargoServicioPorDia: [{ fecha: e.fecha, centavos: 4500 }] });
    expect(texto(conCargo)).toContain('Aparte se cobraron $45.00 de cargo por servicio en línea; no es ingreso de la privada.');
    expect(conCargo).toHaveLength((await generar('pesado-sin-cargo', e)).length); // la frase cabe en la nota: no agrega páginas
    const normal = texto(await generar('normal', entradaNormal()));
    expect(normal).not.toContain('Ese día hubo');
    expect(normal).not.toContain('Aparte se cobraron');
    expect(texto(await generar('vacio', entradaVacia()))).not.toContain('Ese día hubo');
    expect(sin).toContain('hasta el día del reporte. Las devoluciones van en Devoluciones del día.');
  });

  it('el rótulo girado más largo cabe: `arribaNecesario` crece con textos como $1,234,567.89 y respeta el mínimo', () => {
    const doc = new PDFDocument();
    const dia = (rotulo: string) => ({ rotulo });
    expect(arribaNecesario(doc, [dia('$1.00')], 50)).toBe(50);
    expect(arribaNecesario(doc, [dia('$1.00'), dia('$1,234,567,890.89')], 50)).toBeGreaterThan(60);
    expect(arribaNecesario(doc, [], 34)).toBe(34);
  });
});
