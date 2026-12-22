import PDFDocument from 'pdfkit';
import { type Mes, rangoMeses } from '../src/core/meses';
import { type EntradaProyeccion, type FilaProyeccion, proyectar } from '../src/core/proyeccion';
import { filasDeCorrida } from '../src/modulos/proyecciones/corrida';
import { type CorridaGuardada, type FilaGuardada, proyeccionImprimible } from '../src/modulos/proyecciones/pdf/proyeccion-imprimible';
import { bloquesDeProyeccion, renderizarProyeccion } from '../src/modulos/proyecciones/pdf/renderizador';
import { ALTO_UTIL, MARGEN, planDe } from '../src/modulos/reportes/pdf/renderizador';
import { paginasPdf, type PaginaPdf } from './pdf-paginas';

/**
 * Invariantes del PDF ejecutivo de la proyección (spec 014, R-8, AC-10): sin hojas en blanco, sin títulos ni encabezados huérfanos,
 * "Página n de m", nada en el margen del pie y un decimal solo en porcentajes. No usa la base: las filas salen del core con
 * `filasDeCorrida` (las mismas que guarda la API). Va con la integración porque pdfkit (fontkit ESM) pide `--experimental-vm-modules`.
 * Cohortes sintéticas (TAG-n), sin datos del Excel.
 */

const META = { generadoEl: { fecha: '2026-12-15', hora: '08:12' }, generadoPor: 'super.norte' };
const M: Mes = '2026-12';

/** Cohorte sintética determinista: `n` filas con historial mensual, algunas trimestrales, anuales o atrasadas. */
function entrada(n: number, semilla: number, extra: Partial<EntradaProyeccion> = {}): EntradaProyeccion {
  let s = semilla;
  const azar = () => (s = (s * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648;
  const filas: FilaProyeccion[] = [];
  const pagos: EntradaProyeccion['historial']['pagos'][number][] = [];
  for (let i = 0; i < n; i++) {
    const id = `TAG-${i}`;
    const u = azar();
    filas.push({ id, pagadoInicio: u < 0.85 ? '2026-11' : '2026-10', estadoAdmin: u > 0.97 ? 'cancelado' : 'activo', sinCobro: false });
    for (const mes of rangoMeses('2025-01', 24)) {
      const v = azar();
      if (v < 0.7) pagos.push({ tagId: id, mes, meses: 1, origen: 'ticket' });
      else if (v < 0.75) pagos.push({ tagId: id, mes, meses: v < 0.72 ? 12 : 3, origen: 'ticket' });
    }
  }
  return {
    fechaCorrida: '2026-12-05', diaInicio: 1, modalidad: 'por_tag', tarifaMensual: 9000, anualidadMesesCobrados: 11, anualidades: { enLinea: 3, total: 10 }, filas,
    historial: { arranque: '2025-01', pagos }, yCentavos: 450_000, mezcla: { ytd: { efectivo: 700_000, tarjeta: 200_000, transferencia: 100_000 }, anioAnterior: {} }, ...extra,
  };
}

function privada(nombre: string, e: EntradaProyeccion): CorridaGuardada['privadas'][number] {
  const filas = filasDeCorrida({
    fecha: e.fechaCorrida, mes: M, diaInicioPeriodo: e.diaInicio, zonaHoraria: 'America/Monterrey', modalidad: e.modalidad, tarifaMensual: e.tarifaMensual,
    anualidadMesesCobrados: e.anualidadMesesCobrados, mezcla: e.mezcla, resultado: proyectar(e),
  });
  // Ida y vuelta por JSON, como el jsonb guardado.
  return { nombre, filas: JSON.parse(JSON.stringify(filas)) as FilaGuardada[] };
}

const CASOS: [string, CorridaGuardada][] = [
  ['una privada por TAG (300 TAGs)', { fechaCorrida: '2026-12-05', omitidas: [], privadas: [privada('Demo Norte', entrada(300, 7))] }],
  ['por casa, sin mezcla de métodos (sin método asignado)', { fechaCorrida: '2026-12-05', omitidas: [], privadas: [privada('Demo Norte', entrada(40, 3, { modalidad: 'por_unidad', tarifaMensual: 20_000, mezcla: { ytd: {}, anioAnterior: {} } }))] }],
  ['cohorte vacía (nada pendiente)', { fechaCorrida: '2026-12-05', omitidas: [], privadas: [privada('Demo Sur', entrada(0, 1, { yCentavos: 0 }))] }],
  ['Todas con 45 privadas (la tabla por privada se parte)', {
    fechaCorrida: '2026-12-05',
    omitidas: [],
    privadas: Array.from({ length: 45 }, (_, i) => privada(`Privada Demo ${String(i + 1).padStart(2, '0')} con un nombre largo de ejemplo`, entrada(20 + i, 11 + i))),
  }],
  // DV-7: "Todas" con una sola privada calculada y otra sin tarifa (aviso en la primera página).
  ['Todas con una privada omitida (sin tarifa)', { fechaCorrida: '2026-12-05', omitidas: ['Demo Sur'], privadas: [privada('Demo Norte', entrada(300, 7))] }],
  // DV-7 al límite: 45 privadas y 60 omitidas de nombre largo (el aviso se corta con "…" sin desbordar P0).
  ['Todas con 45 privadas y 60 omitidas', {
    fechaCorrida: '2026-12-05',
    omitidas: Array.from({ length: 60 }, (_, i) => `Privada Omitida ${String(i + 1).padStart(2, '0')} con un nombre largo de ejemplo`),
    privadas: Array.from({ length: 45 }, (_, i) => privada(`Privada Demo ${String(i + 1).padStart(2, '0')} con un nombre largo de ejemplo`, entrada(20 + i, 11 + i))),
  }],
];

const TITULOS = /^(Indicadores por mes|Lo pendiente \(Z\) de .*|Confianza|.* por privada|Quiénes entran|Supuestos)( \(continúa\))?$/;
const ENCABEZADOS = new Set(['Indicador', 'dic 2026', 'ene 2027', 'feb 2027', 'Método', 'Monto', '%', 'Mes', 'Confianza', 'Nivel', 'Privada', 'Teórico (X)', 'Cobrado (Y)', 'Pendiente (Z)', 'Estimado', 'Cohorte', 'Cantidad']);
const esPie = (texto: string) => texto.startsWith('Proyección de ingresos · ') || /^Página \d+ de \d+$/.test(texto);
const contenido = (p: PaginaPdf) => p.lineas.filter((l) => !esPie(l.texto));

describe('PDF ejecutivo de la proyección: invariantes (spec 014, AC-10, R-8)', () => {
  describe.each(CASOS)('%s', (_, corrida) => {
    let paginas: PaginaPdf[];
    let pdf: Buffer;
    const imprimible = () => proyeccionImprimible(corrida, META);
    beforeAll(async () => {
      pdf = await renderizarProyeccion(imprimible());
      paginas = paginasPdf(pdf);
    });

    it('el plan no trae desborda y el PDF tiene tantas páginas como el plan (A4 apaisado)', () => {
      const doc = new PDFDocument({ size: 'A4', layout: 'landscape' });
      const plan = planDe(bloquesDeProyeccion(doc, imprimible()));
      expect(plan.flatMap((p) => p.elementos).filter((c) => c.desborda)).toEqual([]);
      expect(paginas).toHaveLength(plan.length);
      expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
      expect(pdf.toString('latin1')).toMatch(/\/MediaBox \[0 0 841\.89 595\.28\]/);
    });

    it('ninguna página está en blanco; "Página n de m" coincide con el total y el pie nombra la corrida', () => {
      paginas.forEach((p, i) => {
        expect(contenido(p).length).toBeGreaterThan(0);
        expect(p.lineas.filter((l) => /^Página \d+ de \d+$/.test(l.texto)).map((l) => l.texto)).toEqual([`Página ${i + 1} de ${paginas.length}`]);
        expect(p.texto).toContain('Proyección de ingresos · ');
        expect(p.texto).toContain('corrida del 5 dic 2026');
      });
    });

    it('nada se dibuja dentro del margen inferior (el pie queda libre)', () => {
      for (const p of paginas) expect(Math.max(...contenido(p).map((l) => l.y))).toBeLessThanOrEqual(MARGEN.arriba + ALTO_UTIL);
    });

    it('la última línea antes del pie no es un título de bloque ni solo encabezados de tabla', () => {
      for (const p of paginas) {
        const lineas = contenido(p);
        const fondo = Math.max(...lineas.map((l) => l.y));
        const ultimas = lineas.filter((l) => l.y > fondo - 0.5);
        expect(ultimas.some((l) => TITULOS.test(l.texto))).toBe(false);
        expect(ultimas.every((l) => ENCABEZADOS.has(l.texto))).toBe(false);
      }
    });

    it('el aviso de omitidas (DV-7) sale solo en la primera página y solo si la corrida omitió privadas', () => {
      const avisos = paginas.map((p) => p.lineas.filter((l) => l.texto.startsWith('No incluidas:')).length);
      expect(avisos.slice(1).every((n) => n === 0)).toBe(true);
      expect(avisos[0]).toBe(corrida.omitidas.length > 0 ? 1 : 0);
    });

    it('trae indicadores, confianza, reparto y supuestos; un decimal solo en porcentajes (H-8); sin NaN ni undefined', () => {
      const todo = paginas.map((p) => p.texto).join('\n');
      for (const t of ['Indicadores por mes', 'Recaudación teórica (X)', 'Cobrado en caja (Y)', 'Pendiente teórico (Z)', 'Estimado (Y + probable)', 'Confianza', 'Quiénes entran', 'Supuestos', 'no es X menos Y']) {
        expect(todo).toContain(t);
      }
      expect(todo).not.toMatch(/NaN|undefined|null|Infinity/);
      // Porcentajes con exactamente un decimal; números con decimales solo en dinero ($x.yy) o porcentajes.
      expect(todo).not.toMatch(/\d+\.\d{2,} %/);
      for (const n of todo.match(/[$\d,]*\d\.\d+(?! %)/g) ?? []) expect(n).toMatch(/^\$[\d,]+\.\d{2}$|^\d+\.\d$/);
    });
  });

  it('el reparto de lo pendiente suma Z, transferencia ≥ 50 % y "sin método" solo sin mezcla (R-5, Q4)', () => {
    const [con, sin] = [CASOS[0][1], CASOS[1][1]].map((c) => proyeccionImprimible(c, META).reparto.segmentos);
    expect(con.map((s) => s.metodo)).toEqual(['efectivo', 'tarjeta', 'transferencia']);
    expect(sin.map((s) => s.metodo)).toEqual(['efectivo', 'tarjeta', 'transferencia', 'sin_metodo']);
    // Mezcla 70/20/10: transferencia 50 + 5 = 55 %; sin mezcla, 50 % y 50 % sin método.
    expect(con.map((s) => s.porcentaje)).toEqual(['35.0 %', '10.0 %', '55.0 %']);
    expect(sin.filter((s) => s.centavos > 0).map((s) => s.porcentaje)).toEqual(['50.0 %', '50.0 %']);
    for (const [c, segs] of [[CASOS[0][1], con], [CASOS[1][1], sin]] as const) {
      expect(segs.reduce((s, x) => s + x.centavos, 0)).toBe(c.privadas[0].filas[0].zCentavos);
      expect(Number(segs.find((s) => s.metodo === 'transferencia')?.porcentaje.replace(' %', ''))).toBeGreaterThanOrEqual(50);
    }
  });

  it('DV-7: el aviso nombra cada omitida "(sin tarifa vigente)" y la corrida se imprime como "Todas" aunque quede una privada', () => {
    const r = proyeccionImprimible(CASOS[4][1], META);
    expect(r.aviso).toBe('No incluidas: Demo Sur (sin tarifa vigente).');
    expect(r.encabezado.subtitulo).toBe('Todas las privadas (1)');
    expect(r.privadas).toEqual([expect.arrayContaining(['Demo Norte'])]);
    expect(proyeccionImprimible(CASOS[0][1], META).aviso).toBeNull();
  });

  it('"Todas": la tabla por privada lleva su total y la confianza total baja mes a mes (D-9, R-7)', () => {
    const r = proyeccionImprimible(CASOS[3][1], META);
    expect(r.privadas).toHaveLength(45);
    expect(r.encabezado.subtitulo).toBe('Todas las privadas (45)');
    const conf = r.confianza.map((f) => Number(f[1].replace(' %', '')));
    expect(conf[1]).toBeLessThan(conf[0]);
    expect(conf[2]).toBeLessThan(conf[1]);
  });
});
