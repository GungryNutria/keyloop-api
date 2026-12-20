import type { Metodo } from '../../../core/tipos';

/**
 * Gráficas vectoriales del reporte de cierre con pdfkit (spec 012, R-12, UX-D13): sin imágenes ni render de navegador. Legibles en
 * gris: la transferencia lleva rayado y todo va con contorno; los valores están siempre en la leyenda o la tabla de al lado.
 */

export const TINTA = '#161C26';
export const GRIS = '#4A5361';
/** Los métodos más "sin método asignado" (reparto de la proyección sin mezcla, spec 014 Q4): blanco con contorno. */
export type MetodoGrafica = Metodo | 'sin_metodo';
// Spec 020 F2: `en_linea` va entre la tarjeta y la transferencia en tono (en gris se distingue además por la leyenda).
export const COLOR_METODO: Record<MetodoGrafica, string> = { efectivo: '#203860', tarjeta: '#6E86AC', transferencia: '#CBD3DE', en_linea: '#9AAAC4', sin_metodo: '#FFFFFF' };
const BARRA = '#385890';
const SIN_COBROS = '#ECECEC';

type Doc = PDFKit.PDFDocument;

/** Rayado a 45° de 1.5 pt cada 4 pt, recortado al trazo que define `trazo` (dentro de save/restore, como pide PDF). */
function rayar(doc: Doc, trazo: () => unknown, x: number, y: number, ancho: number, alto: number): void {
  doc.save();
  trazo();
  doc.clip();
  doc.lineWidth(1.5).strokeColor(GRIS);
  for (let d = -alto; d < ancho + alto; d += 4) doc.moveTo(x + d, y + alto).lineTo(x + d + alto, y).stroke();
  doc.restore();
}

/** Muestra de color de la leyenda (7 × 7 pt), con el mismo relleno que su segmento. */
export function muestra(doc: Doc, metodo: MetodoGrafica, x: number, y: number): void {
  doc.save();
  doc.rect(x, y, 7, 7).fill(COLOR_METODO[metodo]);
  if (metodo === 'transferencia') rayar(doc, () => doc.rect(x, y, 7, 7), x, y, 7, 7);
  doc.rect(x, y, 7, 7).lineWidth(0.5).strokeColor(GRIS).stroke();
  doc.restore();
}

/**
 * Pastel desde las 12 en punto, en sentido horario, en el orden de los segmentos. Un segmento al 100 % es un círculo; los de 0 no se
 * dibujan. Total 0: círculo gris con `vacio` (por omisión `Sin cobros`) al centro.
 */
export function pastel(doc: Doc, cx: number, cy: number, r: number, segmentos: readonly { metodo: MetodoGrafica; centavos: number }[], vacio = 'Sin cobros'): void {
  const total = segmentos.reduce((s, x) => s + x.centavos, 0);
  doc.save();
  if (total === 0) {
    doc.circle(cx, cy, r).fill(SIN_COBROS);
    doc.circle(cx, cy, r).lineWidth(1).strokeColor(GRIS).stroke();
    doc.font('Helvetica').fontSize(8.5).fillColor(GRIS);
    const texto = vacio;
    doc.text(texto, cx - doc.widthOfString(texto) / 2, cy - doc.currentLineHeight() / 2, { lineBreak: false });
    doc.restore();
    return;
  }
  const visibles = segmentos.filter((s) => s.centavos > 0);
  const punto = (a: number): [number, number] => [cx + r * Math.cos(a), cy + r * Math.sin(a)];
  const bordes: number[] = [];
  let acumulado = 0;
  for (const s of visibles) {
    const a0 = -Math.PI / 2 + (2 * Math.PI * acumulado) / total;
    acumulado += s.centavos;
    const a1 = -Math.PI / 2 + (2 * Math.PI * acumulado) / total;
    const trazo = () => {
      if (visibles.length === 1) return doc.circle(cx, cy, r);
      const [x0, y0] = punto(a0);
      const [x1, y1] = punto(a1);
      return doc.path(`M ${cx} ${cy} L ${x0} ${y0} A ${r} ${r} 0 ${a1 - a0 > Math.PI ? 1 : 0} 1 ${x1} ${y1} Z`);
    };
    trazo().fill(COLOR_METODO[s.metodo]);
    if (s.metodo === 'transferencia') rayar(doc, trazo, cx - r, cy - r, 2 * r, 2 * r);
    bordes.push(a0);
  }
  // Separadores de 2 pt en blanco entre segmentos y contorno de 1 pt alrededor del círculo.
  if (visibles.length > 1) {
    doc.lineWidth(2).strokeColor('#FFFFFF');
    for (const a of bordes) {
      const [x, y] = punto(a);
      doc.moveTo(cx, cy).lineTo(x, y).stroke();
    }
  }
  doc.circle(cx, cy, r).lineWidth(1).strokeColor(GRIS).stroke();
  doc.restore();
}

/**
 * Columnas de gasto por mes, alineadas a la base `yBase`: escala lineal sobre el máximo, barra = 62 % del paso, % encima y mes debajo.
 * Los meses sin datos o en 0 no llevan barra ni %. Sin eje Y ni rejilla.
 */
export function columnas(
  doc: Doc,
  x: number,
  yBase: number,
  ancho: number,
  altoUtil: number,
  barras: readonly { etiqueta: string; centavos: number | null; porcentaje: string }[],
): void {
  if (barras.length === 0) return;
  const paso = ancho / barras.length;
  const maximo = Math.max(0, ...barras.map((b) => b.centavos ?? 0));
  doc.save();
  barras.forEach((b, i) => {
    const centro = x + paso * (i + 0.5);
    if (b.centavos !== null && b.centavos > 0 && maximo > 0) {
      const alto = (altoUtil * b.centavos) / maximo;
      doc.rect(centro - (paso * 0.62) / 2, yBase - alto, paso * 0.62, alto).fill(BARRA);
      doc.font('Helvetica-Bold').fontSize(8).fillColor(TINTA);
      doc.text(b.porcentaje, centro - doc.widthOfString(b.porcentaje) / 2, yBase - alto - doc.currentLineHeight(true) - 1, { lineBreak: false });
    }
    doc.font('Helvetica').fontSize(8).fillColor(b.centavos === null ? GRIS : TINTA);
    doc.text(b.etiqueta, centro - doc.widthOfString(b.etiqueta) / 2, yBase + 3, { lineBreak: false });
  });
  doc.moveTo(x, yBase).lineTo(x + ancho, yBase).lineWidth(0.75).strokeColor(GRIS).stroke();
  doc.restore();
}

/** Una serie de `barrasAgrupadas`: color de relleno y, si `rayada`, el rayado de la transferencia (legible en gris). */
export interface SerieBarras {
  nombre: string;
  color: string;
  rayada?: boolean;
}

/**
 * Barras agrupadas (spec 014: X, Y, Z y estimado por mes), alineadas a la base `yBase` y con escala lineal sobre el máximo (rangos
 * incluidos). Un valor nulo no lleva barra (Y de M+1 y M+2); `rango` dibuja un bigote vertical sobre su barra. Las cifras van en la
 * tabla de al lado: aquí solo la etiqueta de cada grupo debajo y la leyenda arriba a la derecha.
 */
export function barrasAgrupadas(
  doc: Doc,
  x: number,
  yBase: number,
  ancho: number,
  altoUtil: number,
  series: readonly SerieBarras[],
  grupos: readonly { etiqueta: string; barras: readonly { valor: number | null; rango?: readonly [number, number] }[] }[],
): void {
  if (grupos.length === 0 || series.length === 0) return;
  const paso = ancho / grupos.length;
  const anchoBarra = (paso * 0.72) / series.length;
  const maximo = Math.max(0, ...grupos.flatMap((g) => g.barras.flatMap((b) => [b.valor ?? 0, b.rango?.[1] ?? 0])));
  const alto = (v: number) => (maximo > 0 ? (altoUtil * v) / maximo : 0);
  doc.save();
  grupos.forEach((g, i) => {
    const x0 = x + paso * i + paso * 0.14;
    g.barras.forEach((b, j) => {
      const s = series[j];
      const bx = x0 + j * anchoBarra;
      if (b.valor !== null && b.valor > 0) {
        const h = alto(b.valor);
        doc.rect(bx + 1, yBase - h, anchoBarra - 2, h).fill(s.color);
        if (s.rayada) rayar(doc, () => doc.rect(bx + 1, yBase - h, anchoBarra - 2, h), bx + 1, yBase - h, anchoBarra - 2, h);
        doc.rect(bx + 1, yBase - h, anchoBarra - 2, h).lineWidth(0.5).strokeColor(GRIS).stroke();
      }
      if (b.rango) {
        const cx = bx + anchoBarra / 2;
        const [y1, y2] = [yBase - alto(b.rango[0]), yBase - alto(b.rango[1])];
        doc.moveTo(cx, y1).lineTo(cx, y2).moveTo(cx - 3, y1).lineTo(cx + 3, y1).moveTo(cx - 3, y2).lineTo(cx + 3, y2).lineWidth(1).strokeColor(TINTA).stroke();
      }
    });
    doc.font('Helvetica').fontSize(8).fillColor(TINTA);
    doc.text(g.etiqueta, x + paso * (i + 0.5) - doc.widthOfString(g.etiqueta) / 2, yBase + 3, { lineBreak: false });
  });
  doc.moveTo(x, yBase).lineTo(x + ancho, yBase).lineWidth(0.75).strokeColor(GRIS).stroke();
  doc.restore();
}

/** Muestra (7 × 7 pt) de una serie de `barrasAgrupadas` para su leyenda. */
export function muestraSerie(doc: Doc, s: SerieBarras, x: number, y: number): void {
  doc.save();
  doc.rect(x, y, 7, 7).fill(s.color);
  if (s.rayada) rayar(doc, () => doc.rect(x, y, 7, 7), x, y, 7, 7);
  doc.rect(x, y, 7, 7).lineWidth(0.5).strokeColor(GRIS).stroke();
  doc.restore();
}
