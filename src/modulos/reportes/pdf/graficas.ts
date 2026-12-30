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

/** Una columna de `columnasDiarias`: segmentos de abajo hacia arriba y los textos ya formateados. */
export interface DiaColumna {
  dia: number;
  centavos: number;
  /** Texto girado sobre la columna (monto o %); vacío si no lleva. */
  rotulo: string;
  /** Texto bajo el número del día (% del mes); vacío si no lleva. */
  pie: string;
  segmentos: readonly { metodo: MetodoGrafica | 'gasto'; centavos: number }[];
}

export interface OpcionesColumnasDiarias {
  /** `total` (R-1): segunda línea bajo el eje con el % del mes y rótulo en monto. `pct` (R-4): una sola línea. */
  modo: 'total' | 'pct';
  /** Día del reporte: su columna va resaltada y en negritas. */
  hoy: number;
  /** Días del mes: el eje los lleva todos; los posteriores al último con datos salen apagados y sin cifra. */
  diasDelMes: number;
  /** Ancho reservado a la izquierda para las etiquetas «Día» y «% del mes» (0 si no hay). */
  izq: number;
  /** Alto mínimo sobre la columna más alta para su rótulo girado; crece si algún rótulo es más largo. */
  arriba: number;
}

const FONDO_HOY = '#E6ECF5';
const TAM_DIA = 8;
const TAM_PCT = 7;
const TAM_ROTULO = 7.5;
const ALTO_RENGLON = 10;
/** Ascendente de Helvetica (718/1000): la línea base de `doc.text(…, y)` queda a `y + 0.718 · tamaño`. */
const ASCENDENTE = 0.718;

/** Texto con su línea base en `base` (pdfkit coloca el borde superior), anclado al centro o al inicio, sin salto de línea. */
function textoBase(doc: Doc, s: string, x: number, base: number, o: { tam: number; negrita?: boolean; color?: string; ancla?: 'centro' | 'inicio' }): void {
  doc.font(o.negrita ? 'Helvetica-Bold' : 'Helvetica').fontSize(o.tam).fillColor(o.color ?? TINTA);
  const tx = o.ancla === 'inicio' ? x : x - doc.widthOfString(s) / 2;
  doc.text(s, tx, base - ASCENDENTE * o.tam, { lineBreak: false });
}

/** Alto que pide el rótulo girado más largo sobre la columna más alta: `minimo`, o más si el texto no cabe (p. ej. `$1,234,567.89`). */
export function arribaNecesario(doc: Doc, dias: readonly Pick<DiaColumna, 'rotulo'>[], minimo: number): number {
  doc.font('Helvetica-Bold').fontSize(TAM_ROTULO);
  return Math.max(minimo, ...dias.map((d) => doc.widthOfString(d.rotulo) + TAM_ROTULO * 0.45 + 3));
}

/**
 * Columnas por día del mes (spec 037, R-1 y R-4): UNA sola tira con todos los días (la leyenda va fuera, el rótulo girado sobre cada
 * columna). Las columnas se apilan por forma de pago (orden de `segmentos`, de abajo hacia arriba, igual que la leyenda) con contorno
 * blanco entre segmentos y contorno gris alrededor; la transferencia va rayada: se lee en gris. Escala lineal sobre el máximo de los
 * `centavos`; un día sin datos (posterior al del reporte) no lleva columna ni cifra. `arriba` crece lo que haga falta para que el rótulo
 * más largo (por ejemplo `$1,234,567.89`) no se salga del bloque.
 */
export function columnasDiarias(doc: Doc, x: number, y: number, ancho: number, alto: number, dias: readonly DiaColumna[], o: OpcionesColumnasDiarias): void {
  const lineas = o.modo === 'total' ? 2 : 1;
  const base = y + alto - lineas * ALTO_RENGLON - 4;
  const arriba = arribaNecesario(doc, dias, o.arriba);
  const util = Math.max(0, base - y - arriba);
  const paso = (ancho - o.izq) / o.diasDelMes;
  const barra = paso * 0.62;
  const maximo = Math.max(0, ...dias.map((d) => d.centavos));
  const cx = (n: number) => x + o.izq + paso * (n - 0.5);
  doc.save();
  doc.rect(cx(o.hoy) - paso / 2, y, paso, alto).fill(FONDO_HOY);
  if (o.modo === 'total') {
    textoBase(doc, 'Día', x, base + ALTO_RENGLON - 1, { tam: TAM_DIA, color: GRIS, ancla: 'inicio' });
    textoBase(doc, '% del mes', x, base + 2 * ALTO_RENGLON - 1, { tam: TAM_PCT, color: GRIS, ancla: 'inicio' });
  }
  for (let n = 1; n <= o.diasDelMes; n++) {
    const d = dias.find((q) => q.dia === n);
    textoBase(doc, String(n), cx(n), base + ALTO_RENGLON - 1, { tam: TAM_DIA, negrita: n === o.hoy, color: d ? TINTA : GRIS });
    if (!d) continue;
    if (d.pie) textoBase(doc, d.pie, cx(n), base + 2 * ALTO_RENGLON - 1, { tam: TAM_PCT, negrita: n === o.hoy });
    let arribaDe = base;
    if (d.centavos > 0 && maximo > 0) {
      const h = (util * d.centavos) / maximo;
      for (const s of d.segmentos.filter((q) => q.centavos > 0)) {
        const hs = (h * s.centavos) / d.centavos;
        arribaDe -= hs;
        const rect = () => doc.rect(cx(n) - barra / 2, arribaDe, barra, hs);
        rect().fill(s.metodo === 'gasto' ? BARRA : COLOR_METODO[s.metodo]);
        if (s.metodo === 'transferencia') rayar(doc, rect, cx(n) - barra / 2, arribaDe, barra, hs);
        if (d.segmentos.length > 1) rect().lineWidth(0.75).strokeColor('#FFFFFF').stroke();
      }
      doc.rect(cx(n) - barra / 2, arribaDe, barra, base - arribaDe).lineWidth(0.45).strokeColor(GRIS).stroke();
    }
    if (maximo > 0 && d.rotulo) {
      // Rótulo girado 90° hacia arriba, con su línea base a la derecha del centro para que el cuerpo del texto quede sobre la columna.
      const tx = cx(n) + TAM_ROTULO * 0.36;
      const ty = arribaDe - TAM_ROTULO * 0.45;
      doc.save();
      doc.rotate(-90, { origin: [tx, ty] });
      doc.font(d.centavos > 0 ? 'Helvetica-Bold' : 'Helvetica').fontSize(TAM_ROTULO).fillColor(d.centavos > 0 ? TINTA : GRIS);
      doc.text(d.rotulo, tx, ty - ASCENDENTE * TAM_ROTULO, { lineBreak: false });
      doc.restore();
    }
  }
  doc.moveTo(x + o.izq, base).lineTo(x + ancho, base).lineWidth(0.75).strokeColor(GRIS).stroke();
  doc.restore();
}

/** Una columna de `columnasApiladas`; `apagada`: sin datos (no ha llegado o es de antes de que la privada empezara). */
export interface ColumnaApilada {
  etiqueta: string;
  apagada: boolean;
  conFondo: boolean;
  segmentos: readonly { metodo: Metodo; centavos: number }[];
}

/** Paso del eje: el menor de 1, 2, 2.5 o 5 × 10ⁿ con 4 divisiones o menos; nunca menos de $100, para que el eje vaya en pesos enteros. */
function pasoDelEje(maximo: number): number {
  const base = 10 ** Math.max(4, Math.floor(Math.log10(maximo / 4)));
  return ([1, 2, 2.5, 5].find((k) => maximo / (k * base) <= 4) ?? 10) * base;
}

/** Columnas apiladas por forma de pago con eje de montos y sin cifras encima (spec 054, Mes). Pide al menos un cobro. */
export function columnasApiladas(doc: Doc, x: number, y: number, ancho: number, alto: number, columnas: readonly ColumnaApilada[]): void {
  const maximo = Math.max(...columnas.map((c) => c.segmentos.reduce((s, q) => s + q.centavos, 0)));
  const eje = pasoDelEje(maximo);
  const tope = Math.ceil(maximo / eje) * eje;
  const rotulo = (c: number) => `$${(c / 100).toLocaleString('en-US')}`;
  const arriba = y + TAM_DIA;
  const base = y + alto - 14;
  const altura = (c: number) => ((base - arriba) * c) / tope;
  doc.save();
  doc.font('Helvetica').fontSize(TAM_DIA);
  const x0 = x + doc.widthOfString(rotulo(tope)) + 12;
  const paso = (x + ancho - x0) / columnas.length;
  const barra = paso * 0.66;
  columnas.forEach((c, i) => {
    if (c.conFondo) doc.rect(x0 + paso * i, arriba, paso, base - arriba).fill('#F3F5F8');
  });
  for (let c = eje; c <= tope; c += eje) {
    const yc = base - altura(c);
    doc.moveTo(x0, yc).lineTo(x + ancho, yc).lineWidth(0.5).strokeColor('#CBD3DE').stroke();
    doc.font('Helvetica').fontSize(TAM_DIA);
    textoBase(doc, rotulo(c), x0 - 5 - doc.widthOfString(rotulo(c)), yc + 3, { tam: TAM_DIA, color: GRIS, ancla: 'inicio' });
  }
  columnas.forEach((c, i) => {
    const cx = x0 + paso * (i + 0.5);
    textoBase(doc, c.etiqueta, cx, base + 10, { tam: TAM_DIA, color: c.apagada ? GRIS : TINTA });
    let yb = base;
    for (const s of c.segmentos.filter((q) => q.centavos > 0)) {
      const h = altura(s.centavos);
      yb -= h;
      const [bx, by] = [cx - barra / 2, yb];
      const rect = () => doc.rect(bx, by, barra, h);
      rect().fill(COLOR_METODO[s.metodo]);
      if (s.metodo === 'transferencia') rayar(doc, rect, bx, by, barra, h);
      rect().lineWidth(0.6).strokeColor('#FFFFFF').stroke();
    }
  });
  doc.moveTo(x0, base).lineTo(x + ancho, base).lineWidth(0.75).strokeColor(GRIS).stroke();
  doc.restore();
}
