import PDFDocument from 'pdfkit';
import { entradaPeriodo } from './escenarios/reporte-periodo';
import { paginasPdf, type PaginaPdf } from './pdf-paginas';
import { armarPeriodo, type EntradaPeriodo } from '../src/modulos/reportes/armar-periodo';
import { periodoImprimible } from '../src/modulos/reportes/pdf/periodo-imprimible';
import { altoUtil, CARTA, MARGEN, planDe } from '../src/modulos/reportes/pdf/renderizador';
import { bloquesDelPeriodo, renderizarPeriodo } from '../src/modulos/reportes/pdf/renderizador-periodo';

/** Invariantes del PDF de Mes y Año (spec 054, T3). No usa la base; va con la integración porque pdfkit pide `--experimental-vm-modules`. */

const META = { generadoEl: { fecha: '2028-01-12', hora: '10:05' }, generadoPor: 'super.norte' };
const imprimible = (e: EntradaPeriodo) => periodoImprimible(armarPeriodo(e), META);
const LARGO = 'Residencial Privada Demostrativa de los Encinos del Norte Segunda Etapa Sección Lomas Altas y Jardines del Poniente Número Doscientos Cuarenta';
const enorme = (e: EntradaPeriodo): EntradaPeriodo => ({
  ...e,
  ingresosPorDia: e.ingresosPorDia.map((x) => ({ ...x, centavos: x.centavos * 90 })), gastosPorDia: e.gastosPorDia.map((x) => ({ ...x, centavos: x.centavos * 90 })),
  reembolsosPorDia: [...(e.reembolsosPorDia ?? []), { fecha: `${e.desde.slice(0, 7)}-22`, metodo: 'en_linea' as const, centavos: 70_000 }].map((x) => ({ ...x, centavos: x.centavos * 90 })),
  ivaPorDia: [{ fecha: e.desde, centavos: 123_456 }], cargoServicioPorDia: [{ fecha: e.desde, centavos: 1_500 }],
  privada: { ...e.privada, nombre: LARGO },
});

const CASOS: [string, EntradaPeriodo, number][] = [
  ['mes de 31 días', entradaPeriodo('mes', '2027-10'), 2],
  ['mes en curso', entradaPeriodo('mes', '2027-10', { hoy: '2027-10-14' }), 2],
  ['mes en su primer día', entradaPeriodo('mes', '2027-10', { hoy: '2027-10-01' }), 2],
  ['mes con montos enormes, IVA, cargo, tres devoluciones y nombre largo', enorme(entradaPeriodo('mes', '2027-10')), 2],
  ['mes con datos desde el 5', entradaPeriodo('mes', '2026-10', { datosDesde: '2026-10-05', primerCorte: '2026-10-05' }), 2],
  ['mes sin movimientos', entradaPeriodo('mes', '2027-10', { ingresosPorDia: [], gastosPorDia: [], reembolsosPorDia: [], cortes: [] }), 2],
  ['mes anterior a la privada', entradaPeriodo('mes', '2026-08', { cortes: [], ingresosPorDia: [], gastosPorDia: [], reembolsosPorDia: [] }), 1],
  ['privada sin datos', entradaPeriodo('mes', '2027-10', { datosDesde: null, primerCorte: null }), 1],
  ['año', entradaPeriodo('anio', '2027'), 1],
  ['año en curso con datos desde octubre', entradaPeriodo('anio', '2026', { hoy: '2026-12-14' }), 1],
  ['año con montos enormes, IVA, cargo, tres devoluciones y nombre largo', enorme(entradaPeriodo('anio', '2027')), 1],
  ['año vacío', entradaPeriodo('anio', '2025', { cortes: [], ingresosPorDia: [], gastosPorDia: [], reembolsosPorDia: [] }), 1],
];

const esPie = (t: string) => / · Generado el 12 ene 2028, 10:05 por super\.norte$/.test(t) || /^Página \d+ de \d+$/.test(t);
const contenido = (p: PaginaPdf) => p.lineas.filter((l) => !esPie(l.texto));
/** Las celdas de un renglón de la tabla, de izquierda a derecha, a partir del texto de su primera columna. */
const renglon = (p: PaginaPdf, primera: string): string[] => {
  const y = Math.max(...p.lineas.filter((l) => l.texto === primera).map((l) => l.y));
  return p.lineas.filter((l) => Math.abs(l.y - y) < 0.5).sort((a, b) => a.x - b.x).map((l) => l.texto);
};

describe('PDF de Mes y Año (spec 054)', () => {
  describe.each(CASOS)('%s', (_, entrada, hojas) => {
    let pdf: Buffer;
    let paginas: PaginaPdf[];
    beforeAll(async () => {
      pdf = await renderizarPeriodo(imprimible(entrada));
      paginas = paginasPdf(pdf);
    });

    it(`carta apaisada en ${hojas} hoja(s), sin desborde ni hojas en blanco, con el pie completo`, () => {
      const plan = planDe(bloquesDelPeriodo(new PDFDocument({ size: 'LETTER', layout: 'landscape' }), imprimible(entrada)), CARTA);
      expect(plan.flatMap((p) => p.elementos).filter((c) => c.desborda)).toEqual([]);
      expect([paginas.length, plan.length]).toEqual([hojas, hojas]);
      expect(new Set(pdf.toString('latin1').match(/\/MediaBox \[[^\]]*\]/g))).toEqual(new Set(['/MediaBox [0 0 792 612]']));
      paginas.forEach((p, i) => {
        expect(p.lineas.filter((l) => esPie(l.texto)).map((l) => l.texto)).toEqual([expect.stringMatching(/^Reporte del (mes|año) · .+ · Generado el 12 ene 2028, 10:05 por super\.norte$/), `Página ${i + 1} de ${hojas}`]);
        expect(contenido(p).length).toBeGreaterThan(3);
        expect(Math.max(...contenido(p).map((l) => l.y))).toBeLessThanOrEqual(MARGEN.arriba + altoUtil(CARTA));
        expect(Math.min(...p.lineas.map((l) => l.x))).toBeGreaterThanOrEqual(MARGEN.izquierda - 0.01);
      });
      expect(paginas[0].texto).toContain('Generado el\n12 ene 2028, 10:05');
    });

    it('trae los totales de los datos y un renglón por fila; nada recortado ni con textos prohibidos', () => {
      const r = armarPeriodo(entrada);
      const i = imprimible(entrada);
      const ultima = paginas[paginas.length - 1];
      expect(renglon(ultima, 'Total')).toEqual(i.renglones.total);
      for (const f of i.renglones.filas) expect(renglon(ultima, f.celdas[0])).toEqual(f.celdas);
      const centavos = (t: string) => Math.round(Number(t.replace('–', '-').replace(/[$,]/g, '')) * 100);
      const n = r.metodos.length;
      expect(i.renglones.total.slice(1, n + 3).map(centavos)).toEqual([...r.resultados.filas.map((f) => f.valores[0]), ...r.resultados.totalesColumna]);
      const neto = i.renglones.encabezados.indexOf('Neto');
      expect([centavos(i.renglones.total[neto]), Number(i.renglones.total[neto + 1].replace(',', ''))]).toEqual([r.resultados.granTotal, r.tickets]);
      for (const c of i.resumen) expect(paginas[0].texto).toContain(`${c.etiqueta}\n${c.monto}`);
      const todo = paginas.map((p) => contenido(p).map((l) => l.texto).join('\n')).join('\n');
      expect(todo).not.toMatch(/…|NaN|undefined|null|Infinity|−|banco/i);
      expect(todo.match(/^Sin cerrar$/gm)?.length ?? 0).toBe(r.tipo === 'mes' ? r.cortes.diasSinCerrar : 0);
    });
  });

  it('mes: días sin cerrar «con efectivo» y cambios posteriores, a la vista en la hoja 1; los 31 días en la 2', async () => {
    const [uno, dos] = paginasPdf(await renderizarPeriodo(imprimible(entradaPeriodo('mes', '2027-10'))));
    const seguido = uno.texto.replace(/\n/g, '');
    expect(seguido).toContain('Accesos Demo · Demo Norte · 1 al 31 oct 2027 · 3 días con efectivo sin cerrar');
    expect(seguido).toContain('Lo que se guardó al cerrar 23 días. 3 días con efectivo sin cerrar; lo cobrado y los gastos sí están sumados.');
    expect(seguido).toContain('2 días con cambios después del cierre: +$100.00 en efectivo, ya en el neto.');
    expect(['Retiros para corte', 'Faltantes', 'Sobrantes'].map((t) => renglon(uno, t).at(-1))).toEqual(['$40,000.00', '$170.00', '$45.00']);
    expect(dos.lineas.filter((l) => /^(dom|lun|mar|mié|jue|vie|sáb) \d+$/.test(l.texto))).toHaveLength(31);
    expect(dos.lineas[0].texto).toBe('Día por día · Octubre 2027');
  });

  it('nombre largo: el pie recorta la privada y conserva la fecha; el encabezado la lleva completa', async () => {
    const [p] = paginasPdf(await renderizarPeriodo(imprimible({ ...entradaPeriodo('anio', '2027'), privada: { id: 'p', nombre: LARGO } })));
    expect(p.lineas.find((l) => esPie(l.texto))?.texto).toMatch(/^Reporte del año · Residencial .+… · 2027 · Generado el /);
    expect(p.texto.replace(/\n/g, '')).toContain(LARGO);
  });
});
