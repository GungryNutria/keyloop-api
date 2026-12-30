import PDFDocument from 'pdfkit';
import { columnas as dibujarColumnas, columnasDiarias, COLOR_METODO, GRIS, muestra, pastel as dibujarPastel, TINTA } from './graficas';
import { paginar, type Colocado, type Elemento, type Pagina } from './paginacion';
import {
  NOTA_AJUSTES, NOTA_GASTO_DIARIO, NOTA_GRAFICA_GASTO, NOTA_GRAFICA_RECAUDACION, NOTA_REDONDEO, NOTA_REEMBOLSOS, NOTA_RETENIDO, NOTA_SIN_AUTORIZACION, SIN_AJUSTES, SIN_COBROS_MES, SIN_GASTOS_MES, SIN_TICKETS,
  type PastelImprimible, type ReporteImprimible,
} from './reporte-imprimible';

/**
 * Renderizador pdfkit del reporte de cierre (spec 012, R-8, D-7, D-12). Sus piezas de texto, tabla, `componer` y `planDe` las reusa el
 * PDF de la proyección (spec 014, D-15). Reglas:
 * 1. Cada bloque se mide con el mismo layout con que se dibuja: `medir*()` devuelve los altos para `paginar` y un `dibujar()` que
 *    coloca todo con esos mismos altos.
 * 2. `ALTO_UTIL` sale de las constantes de la página (alto − márgenes); el pie queda fuera.
 * 3. `addPage` solo según el plan de `paginar`: una página nace solo para colocar algo.
 * 4. Las celdas nunca dejan que pdfkit parta el texto: una línea sin `width` (`lineBreak: false`, recortada con "…" si hace falta) o,
 *    en Concepto y encabezados, `width` + `height` con `ellipsis`.
 * 5. El pie se dibuja al final sobre `bufferPages`, con `margins.bottom = 0` y `lineBreak: false` (si no, pdfkit agrega una hoja).
 * 6. Si el plan trae `desborda`, falla: es un defecto de layout, no se dibuja encima del pie.
 */

type Doc = PDFKit.PDFDocument;

// A4 apaisado (pdfkit: 841.89 × 595.28 pt) y márgenes del diseño (04-reporte-pdf.md).
export const PAGINA_ANCHO = 841.89;
export const PAGINA_ALTO = 595.28;
export const MARGEN = { arriba: 28, izquierda: 28, derecha: 28, abajo: 36 } as const;
export const ANCHO_UTIL = PAGINA_ANCHO - MARGEN.izquierda - MARGEN.derecha;
export const ALTO_UTIL = PAGINA_ALTO - MARGEN.arriba - MARGEN.abajo;
/** Separación entre bloques; `paginar` no la suma arriba de una página. */
export const SEPARACION = 12;

/** Página apaisada: medidas de pdfkit y la línea del pie. Los márgenes son los mismos en todas. */
export interface Hoja {
  tamano: 'A4' | 'LETTER';
  ancho: number;
  alto: number;
  yPie: number;
}
/** La de siempre (Día y Proyección): es la de omisión de `nuevoDocumento`, `planDe` y `componer`. */
export const A4: Hoja = { tamano: 'A4', ancho: PAGINA_ANCHO, alto: PAGINA_ALTO, yPie: 573 };
/** Carta (spec 054: Mes y Año). */
export const CARTA: Hoja = { tamano: 'LETTER', ancho: 792, alto: 612, yPie: 590 };
export const anchoUtil = (h: Hoja): number => h.ancho - MARGEN.izquierda - MARGEN.derecha;
export const altoUtil = (h: Hoja): number => h.alto - MARGEN.arriba - MARGEN.abajo;

export const FONDO_ENCABEZADO = '#F3F5F8';
export const FONDO_RESALTADA = '#E6ECF5';
export const LINEA_FILA = '#CBD3DE';
const TAM_TABLA = 8.5;
const TAM_REDUCIDO = 7.5;
export const TAM_NOTA = 7.5;
export const PAD_X = 4;
const FILA_MIN = 12;
const ENCABEZADO_MIN = 13;

export interface BloquePdf {
  elemento: Elemento;
  /** Dibuja lo colocado por el plan con su borde superior en `y` (en una tabla, solo el tramo `c.filas`). */
  dibujar(doc: Doc, x: number, y: number, c: Colocado): void;
}

// ---------- texto ----------

export function fuente(doc: Doc, negrita: boolean, tam: number): Doc {
  return doc.font(negrita ? 'Helvetica-Bold' : 'Helvetica').fontSize(tam);
}

export function altoLinea(doc: Doc, negrita: boolean, tam: number): number {
  return fuente(doc, negrita, tam).currentLineHeight(true);
}

/** Recorta con "…" lo que no cabe en `ancho` con la fuente actual. */
export function recortar(doc: Doc, texto: string, ancho: number): string {
  if (doc.widthOfString(texto) <= ancho) return texto;
  let s = texto;
  while (s.length > 0 && doc.widthOfString(`${s}…`) > ancho) s = s.slice(0, -1);
  return `${s.trimEnd()}…`;
}

export type Alineacion = 'left' | 'right' | 'center';
export interface Estilo {
  negrita?: boolean;
  tam?: number;
  color?: string;
  align?: Alineacion;
}

/** Una línea sin `width` (pdfkit no la parte ni agrega páginas), alineada a mano y centrada en el alto de la celda. */
export function linea(doc: Doc, texto: string, x: number, y: number, ancho: number, alto: number, e: Estilo = {}): void {
  fuente(doc, e.negrita ?? false, e.tam ?? TAM_TABLA).fillColor(e.color ?? TINTA);
  const t = recortar(doc, texto, Math.max(0, ancho - 2 * PAD_X));
  const w = doc.widthOfString(t);
  const tx = e.align === 'right' ? x + ancho - PAD_X - w : e.align === 'center' ? x + (ancho - w) / 2 : x + PAD_X;
  doc.text(t, tx, y + (alto - doc.currentLineHeight()) / 2, { lineBreak: false });
}

/** Alto de un texto que puede ocupar hasta `lineas` líneas en `ancho`. */
export function altoTexto(doc: Doc, texto: string, ancho: number, e: Estilo, lineas: number): number {
  fuente(doc, e.negrita ?? false, e.tam ?? TAM_TABLA);
  return Math.min(doc.heightOfString(texto, { width: ancho }), lineas * doc.currentLineHeight(true));
}

/** Texto en varias líneas con `width` y `height` explícitos: lo que no cabe se corta con "…" (nunca invade lo de abajo). */
export function parrafo(doc: Doc, texto: string, x: number, y: number, ancho: number, alto: number, e: Estilo = {}): void {
  fuente(doc, e.negrita ?? false, e.tam ?? TAM_TABLA).fillColor(e.color ?? TINTA);
  doc.text(texto, x, y, { width: ancho, height: alto, ellipsis: true, align: e.align ?? 'left' });
}

export function raya(doc: Doc, x0: number, y0: number, x1: number, y1: number, grosor: number, color: string): void {
  doc.save().moveTo(x0, y0).lineTo(x1, y1).lineWidth(grosor).strokeColor(color).stroke().restore();
}

// ---------- título de bloque ----------

export function altoTitulo(doc: Doc): number {
  return altoLinea(doc, true, 10.5) + 2 + 1 + 4;
}

/** Bold 10.5 con una línea de 1 pt debajo. */
export function titulo(doc: Doc, texto: string, x: number, y: number, ancho: number): void {
  const h = altoLinea(doc, true, 10.5);
  linea(doc, texto, x - PAD_X, y, ancho + PAD_X, h, { negrita: true, tam: 10.5 });
  raya(doc, x, y + h + 2.5, x + ancho, y + h + 2.5, 1, TINTA);
}

export function altoNota(doc: Doc): number {
  return 3 + altoLinea(doc, false, TAM_NOTA);
}

export function nota(doc: Doc, x: number, y: number, ancho: number, texto = NOTA_REDONDEO): void {
  linea(doc, texto, x - PAD_X, y + 3, ancho + PAD_X, altoLinea(doc, false, TAM_NOTA), { tam: TAM_NOTA, color: GRIS });
}

// ---------- tablas ----------

export interface ColumnaTabla {
  ancho: number;
  align: Alineacion;
  /** Texto largo (Concepto): hasta 2 líneas con "…" (o hasta `lineas`). */
  multilinea?: boolean;
  /** Spec 037: tope de líneas de una celda multilínea (por omisión 2). Implica `multilinea`. El alto de la fila es el que el texto pida, hasta el tope. */
  lineas?: number;
  /** Texto corto que se recorta con "…" en vez de forzar la letra chica (Autorizó, Registró). */
  recortable?: boolean;
}

export interface FilaTabla {
  celdas: string[];
  /** `apagada`: gris con el monto tachado (gasto cancelado); `gris`: solo gris (mes sin datos). */
  estilo?: 'total' | 'resaltada' | 'apagada' | 'gris';
  /** La primera celda ocupa este número de columnas (la fila Total de Gastos del día). */
  abarca?: number;
  /** Una marca de método antes del texto de la primera celda (leyenda del pastel). */
  muestra?: keyof typeof COLOR_METODO;
  /** Columnas en negritas en una fila que no lo es (Cobrado y Neto de Mes y Año). */
  negritas?: readonly number[];
}

export interface LayoutTabla {
  columnas: ColumnaTabla[];
  encabezados: string[];
  filas: FilaTabla[];
  tam: number;
  altoEncabezado: number;
  altosFilas: number[];
  ancho: number;
}

const esMultilinea = (c: ColumnaTabla | undefined): boolean => c !== undefined && (c.multilinea === true || c.lineas !== undefined);
const maxLineas = (c: ColumnaTabla): number => c.lineas ?? 2;

/** Mide una tabla: elige la letra (8.5, o 7.5 para toda la tabla si una cifra no cabe) y el alto de cada fila. */
export function medirTabla(doc: Doc, columnas: ColumnaTabla[], encabezados: string[], filas: FilaTabla[]): LayoutTabla {
  const cabe = (tam: number) =>
    filas.every((f) =>
      f.celdas.every((t, i) => {
        // Con `abarca`, la celda i (> 0) cae en la columna i + abarca − 1.
        const col = columnas[i === 0 || !f.abarca ? i : i + f.abarca - 1];
        if (!col || col.multilinea || col.lineas !== undefined || col.recortable || (f.abarca && i === 0)) return true;
        return fuente(doc, f.estilo === 'total' || f.estilo === 'resaltada' || (f.negritas?.includes(i) ?? false), tam).widthOfString(t) <= col.ancho - 2 * PAD_X - (f.muestra && i === 0 ? 10 : 0);
      }),
    );
  const tam = cabe(TAM_TABLA) ? TAM_TABLA : TAM_REDUCIDO;
  const lh = altoLinea(doc, false, tam);
  const altoEncabezado = Math.max(ENCABEZADO_MIN, ...encabezados.map((t, i) => altoTexto(doc, t, columnas[i].ancho - 2 * PAD_X, { negrita: true, tam }, 2) + 4));
  const altosFilas = filas.map((f) =>
    Math.max(FILA_MIN, lh + 2, ...f.celdas.map((t, i) => (esMultilinea(columnas[i]) && !f.abarca ? altoTexto(doc, t, columnas[i].ancho - 2 * PAD_X, { tam }, maxLineas(columnas[i])) + 4 : 0))),
  );
  return { columnas, encabezados, filas, tam, altoEncabezado, altosFilas, ancho: columnas.reduce((s, c) => s + c.ancho, 0) };
}

export function dibujarEncabezado(doc: Doc, t: LayoutTabla, x: number, y: number): void {
  doc.save().rect(x, y, t.ancho, t.altoEncabezado).fill(FONDO_ENCABEZADO).restore();
  let cx = x;
  t.columnas.forEach((col, i) => {
    const texto = t.encabezados[i] ?? '';
    const h = altoTexto(doc, texto, col.ancho - 2 * PAD_X, { negrita: true, tam: t.tam }, 2);
    if (h > altoLinea(doc, true, t.tam) + 0.01) parrafo(doc, texto, cx + PAD_X, y + (t.altoEncabezado - h) / 2, col.ancho - 2 * PAD_X, h, { negrita: true, tam: t.tam, align: col.align });
    else linea(doc, texto, cx, y, col.ancho, t.altoEncabezado, { negrita: true, tam: t.tam, align: col.align });
    cx += col.ancho;
  });
  raya(doc, x, y + t.altoEncabezado, x + t.ancho, y + t.altoEncabezado, 0.75, GRIS);
}

/** Dibuja las filas `[desde, hasta)` desde `y`; devuelve el `y` final. */
export function dibujarFilas(doc: Doc, t: LayoutTabla, x: number, y: number, desde: number, hasta: number): number {
  for (let i = desde; i < hasta; i++) {
    const f = t.filas[i];
    const h = t.altosFilas[i];
    const negrita = f.estilo === 'total' || f.estilo === 'resaltada';
    const color = f.estilo === 'apagada' || f.estilo === 'gris' ? GRIS : TINTA;
    if (f.estilo === 'resaltada') doc.save().rect(x, y, t.ancho, h).fill(FONDO_RESALTADA).restore();
    if (f.estilo === 'total') raya(doc, x, y, x + t.ancho, y, 1, TINTA);
    else raya(doc, x, y + h, x + t.ancho, y + h, 0.5, LINEA_FILA);
    let cx = x;
    let col = 0;
    f.celdas.forEach((texto, i) => {
      const span = i === 0 && f.abarca ? f.abarca : 1;
      const def = t.columnas[col];
      const ancho = t.columnas.slice(col, col + span).reduce((s, c) => s + c.ancho, 0);
      if (esMultilinea(def) && span === 1) {
        // Centrado en la fila como las celdas de una línea: el interlineado del último renglón no cuenta.
        const hTexto = altoTexto(doc, texto, ancho - 2 * PAD_X, { tam: t.tam }, maxLineas(def));
        const gap = altoLinea(doc, false, t.tam) - fuente(doc, false, t.tam).currentLineHeight();
        parrafo(doc, texto, cx + PAD_X, y + (h - hTexto + gap) / 2, ancho - 2 * PAD_X, hTexto, { tam: t.tam, color });
      } else if (i === 0 && f.muestra) {
        muestra(doc, f.muestra, cx + PAD_X, y + (h - 7) / 2);
        linea(doc, texto, cx + 10, y, ancho - 10, h, { negrita, tam: t.tam, color, align: def.align });
      } else {
        linea(doc, texto, cx, y, ancho, h, { negrita: negrita || (f.negritas?.includes(i) ?? false), tam: t.tam, color, align: span > 1 ? 'left' : def.align });
        // Un gasto cancelado lleva el monto tachado (y el estado escrito: nunca solo el estilo).
        if (f.estilo === 'apagada' && i === f.celdas.length - 1) {
          fuente(doc, false, t.tam);
          const w = doc.widthOfString(texto);
          raya(doc, cx + ancho - PAD_X - w, y + h / 2, cx + ancho - PAD_X, y + h / 2, 0.5, GRIS);
        }
      }
      cx += ancho;
      col += span;
    });
    y += h;
  }
  return y;
}

export const altoTabla = (t: LayoutTabla) => t.altoEncabezado + t.altosFilas.reduce((s, a) => s + a, 0);

export function dibujarTabla(doc: Doc, t: LayoutTabla, x: number, y: number): number {
  dibujarEncabezado(doc, t, x, y);
  return dibujarFilas(doc, t, x, y + t.altoEncabezado, 0, t.filas.length);
}

// ---------- bloques ----------

/** B0: encabezado, solo en la página 1. */
function medirEncabezado(doc: Doc, r: ReporteImprimible): BloquePdf {
  const hTitulo = altoLinea(doc, true, 15);
  const hSub = altoLinea(doc, false, 9);
  const hEstado = altoLinea(doc, true, 9);
  const alto = Math.max(hTitulo, hEstado) + 2 + hSub;
  const mitad = ANCHO_UTIL / 2;
  return {
    elemento: { tipo: 'bloque', id: 'B0', alto },
    dibujar(d, x, y) {
      linea(d, r.encabezado.titulo, x - PAD_X, y, mitad, hTitulo, { negrita: true, tam: 15 });
      linea(d, r.encabezado.subtitulo, x - PAD_X, y + alto - hSub, mitad, hSub, { tam: 9, color: GRIS });
      linea(d, r.encabezado.estado, x + mitad, y + alto - hSub - 2 - hEstado, mitad + PAD_X, hEstado, { negrita: true, tam: 9, align: 'right' });
      linea(d, r.encabezado.periodos, x + mitad, y + alto - hSub, mitad + PAD_X, hSub, { tam: 9, color: GRIS, align: 'right' });
    },
  };
}

/** B1: una rejilla con los 3 `TablaConTotales` (DÍA | MTD | YTD), sin totales entre periodos (D-10). */
function medirResultados(doc: Doc, r: ReporteImprimible): BloquePdf {
  const anchoMetodo = 80;
  const anchoCifra = (ANCHO_UTIL - anchoMetodo) / 9;
  const columnas: ColumnaTabla[] = [{ ancho: anchoMetodo, align: 'left' }, ...Array.from({ length: 9 }, () => ({ ancho: anchoCifra, align: 'right' as const }))];
  const sub = ['Ingresos', 'Gastos', 'Neto'];
  const t = medirTabla(doc, columnas, ['Método', ...sub, ...sub, ...sub], [
    ...r.resultados.filas.map((f) => ({ celdas: [f.metodo, ...f.celdas] })),
    // Spec 019: la fila "– Reembolsos" (solo Neto; raya corta: Helvetica estándar no trae el signo menos) y su desglose por método en gris, antes del Total.
    ...(r.resultados.reembolsos
      ? [
          { celdas: ['– Devoluciones', ...r.resultados.reembolsos.celdas] },
          ...r.resultados.reembolsos.metodos.map((m) => ({ celdas: [`  ${m.metodo}`, ...m.celdas], estilo: 'gris' as const })),
        ]
      : []),
    { celdas: ['Total', ...r.resultados.total], estilo: 'total' as const },
    // Spec 025: el cargo por servicio en línea, informativo, después del Total y en gris: no se suma (lo cobra InnovAccess aparte del
    // ticket). Etiqueta corta: la columna Método mide 80 pt y una más larga reduciría toda la tabla.
    // Spec 044: igual, el IVA de los tickets vigentes con factura.
    ...(r.resultados.ivaIncluido ? [{ celdas: ['IVA incluido', ...r.resultados.ivaIncluido], estilo: 'gris' as const }] : []),
    ...(r.resultados.cargoServicio ? [{ celdas: ['Cargo servicio', ...r.resultados.cargoServicio], estilo: 'gris' as const }] : []),
  ]);
  const hGrupo = 2 * altoLinea(doc, true, t.tam) + 4;
  const hTitulo = altoTitulo(doc);
  const alto = hTitulo + hGrupo + altoTabla(t);
  return {
    elemento: { tipo: 'bloque', id: 'B1', alto },
    dibujar(d, x, y) {
      titulo(d, 'Resultados: ingresos, gastos y neto', x, y, ANCHO_UTIL);
      const yg = y + hTitulo;
      d.save().rect(x, yg, t.ancho, hGrupo).fill(FONDO_ENCABEZADO).restore();
      const lh = altoLinea(d, true, t.tam);
      r.resultados.grupos.forEach((g, i) => {
        const gx = x + anchoMetodo + i * 3 * anchoCifra;
        linea(d, g.nombre, gx, yg + 2, 3 * anchoCifra, lh, { negrita: true, tam: t.tam, align: 'center' });
        linea(d, g.periodo, gx, yg + 2 + lh, 3 * anchoCifra, lh, { tam: t.tam, align: 'center' });
        raya(d, gx + 4, yg + hGrupo, gx + 3 * anchoCifra - 4, yg + hGrupo, 0.5, LINEA_FILA);
      });
      const fin = dibujarTabla(d, t, x, yg + hGrupo);
      // Línea vertical después de cada Neto: separa los periodos.
      for (let i = 1; i <= 2; i++) raya(d, x + anchoMetodo + i * 3 * anchoCifra, yg, x + anchoMetodo + i * 3 * anchoCifra, fin, 0.5, LINEA_FILA);
    },
  };
}

/** B2: tres pasteles (DÍA, MTD al centro, YTD) con su gran total encima y la leyenda-tabla con su fila Total. */
function medirFormaDePago(doc: Doc, r: ReporteImprimible): BloquePdf {
  const hueco = 14;
  const anchoCol = (ANCHO_UTIL - 2 * hueco) / 3;
  const radio = 52;
  const leyendas = r.pagos.map((p: PastelImprimible) =>
    medirTabla(doc, [{ ancho: 104, align: 'left' }, { ancho: 82, align: 'right' }, { ancho: 50, align: 'right' }], ['Método', 'Monto', '%'], [
      ...p.segmentos.map((s) => ({ celdas: [s.etiqueta, s.monto, s.porcentaje], muestra: s.metodo })),
      { celdas: ['Total', p.granTotal, p.totalPorcentaje], estilo: 'total' as const },
    ]),
  );
  const hEtiqueta = altoLinea(doc, true, 8.5);
  const hTotal = altoLinea(doc, true, 13);
  const hTitulo = altoTitulo(doc);
  const altoColumna = hEtiqueta + 1 + hTotal + 4 + 2 * radio + 6 + Math.max(...leyendas.map(altoTabla));
  const alto = hTitulo + altoColumna + altoNota(doc);
  return {
    elemento: { tipo: 'bloque', id: 'B2', alto },
    dibujar(d, x, y) {
      titulo(d, 'Forma de pago', x, y, ANCHO_UTIL);
      r.pagos.forEach((p, i) => {
        const cx = x + i * (anchoCol + hueco);
        let cy = y + hTitulo;
        linea(d, p.etiqueta, cx, cy, anchoCol, hEtiqueta, { negrita: true, tam: 8.5, color: GRIS, align: 'center' });
        cy += hEtiqueta + 1;
        linea(d, p.granTotal, cx, cy, anchoCol, hTotal, { negrita: true, tam: 13, align: 'center' });
        cy += hTotal + 4;
        dibujarPastel(d, cx + anchoCol / 2, cy + radio, radio, p.segmentos);
        cy += 2 * radio + 6;
        dibujarTabla(d, leyendas[i], cx + (anchoCol - leyendas[i].ancho) / 2, cy);
      });
      nota(d, x, y + hTitulo + altoColumna, ANCHO_UTIL);
    },
  };
}

/** B3: Efectivo en caja (del snapshot) | Productividad del día; un solo bloque: sus mitades nunca se separan. */
function medirDelDia(doc: Doc, r: ReporteImprimible): BloquePdf {
  const hueco = 14;
  const anchoIzq = (ANCHO_UTIL - hueco) / 2.3;
  const anchoDer = ANCHO_UTIL - hueco - anchoIzq;
  const hTitulo = altoTitulo(doc);
  const caja = r.caja.filas
    ? medirTabla(doc, [{ ancho: anchoIzq * 0.5, align: 'left' }, { ancho: anchoIzq * 0.5, align: 'right' }], [], r.caja.filas.map((f) => ({ celdas: [f.etiqueta, f.valor], estilo: f.total ? ('total' as const) : undefined })))
    : null;
  const altoFilas = caja ? altoTabla(caja) - caja.altoEncabezado : altoTexto(doc, r.caja.sinCerrar ?? '', anchoIzq, { tam: 9 }, 3);
  const avisos = r.caja.avisos.join(' ');
  const hAvisos = avisos === '' ? 0 : altoTexto(doc, avisos, anchoIzq, { tam: TAM_NOTA }, 6);
  const altoCaja = altoFilas + (hAvisos > 0 ? 3 + hAvisos : 0);
  const anchoProd = anchoDer / 5;
  const prod = medirTabla(doc, Array.from({ length: 5 }, () => ({ ancho: anchoProd, align: 'right' as const })), r.productividad.encabezados, [{ celdas: r.productividad.valores }]);
  const hNota = altoTexto(doc, r.productividad.nota, anchoDer, { tam: TAM_NOTA }, 3);
  const alto = hTitulo + Math.max(altoCaja, altoTabla(prod) + 3 + hNota);
  return {
    elemento: { tipo: 'bloque', id: 'B3', alto },
    dibujar(d, x, y) {
      titulo(d, r.caja.titulo, x, y, anchoIzq);
      if (caja) dibujarFilas(d, caja, x, y + hTitulo, 0, caja.filas.length);
      else parrafo(d, r.caja.sinCerrar ?? '', x, y + hTitulo, anchoIzq, altoFilas, { tam: 9 });
      if (hAvisos > 0) parrafo(d, avisos, x, y + hTitulo + altoFilas + 3, anchoIzq, hAvisos, { tam: TAM_NOTA });
      const xd = x + anchoIzq + hueco;
      titulo(d, 'Productividad del día', xd, y, anchoDer);
      const fin = dibujarTabla(d, prod, xd, y + hTitulo);
      parrafo(d, r.productividad.nota, xd, fin + 3, anchoDer, hNota, { tam: TAM_NOTA, color: GRIS });
    },
  };
}

/**
 * Una `tabla` paginable con su título (que va en `altoEncabezado`) y, opcionalmente, una nota bajo la última fila: `true` = la nota de
 * redondeo; un texto = esa nota. `conTotal` (por omisión sí): la última fila es el total y nunca abre sola un tramo (las tablas de
 * Ajustes y Reembolsos no llevan total).
 */
export function bloqueTabla(doc: Doc, id: string, texto: string, t: LayoutTabla, conNota: boolean | string, conTotal = true): BloquePdf {
  const hTitulo = altoTitulo(doc);
  const textoNota = typeof conNota === 'string' ? conNota : NOTA_REDONDEO;
  const hNota = conNota ? altoNota(doc) : 0;
  const altosFilas = t.altosFilas.map((a, i) => (i === t.altosFilas.length - 1 ? a + hNota : a));
  return {
    // Título + encabezado + 3 filas para empezar (D-13); la fila total nunca abre sola un tramo.
    elemento: { tipo: 'tabla', id, altoEncabezado: hTitulo + t.altoEncabezado, altosFilas, filasMinimas: 3, ultimaFilaEsTotal: conTotal },
    dibujar(d, x, y, c) {
      const { desde, hasta } = c.filas ?? { desde: 0, hasta: t.filas.length };
      titulo(d, c.continuacion ? `${texto} (continúa)` : texto, x, y, t.ancho);
      dibujarEncabezado(d, t, x, y + hTitulo);
      const fin = dibujarFilas(d, t, x, y + hTitulo + t.altoEncabezado, desde, hasta);
      if (conNota && hasta === t.filas.length) nota(d, x, fin, t.ancho, textoNota);
    },
  };
}

/** Un bloque con su título y una línea (listas vacías: «Sin gastos registrados este día.»). */
function bloqueVacio(doc: Doc, id: string, texto: string, linea1: string): BloquePdf {
  const hTitulo = altoTitulo(doc);
  const h = altoLinea(doc, false, 9);
  return {
    elemento: { tipo: 'bloque', id, alto: hTitulo + h },
    dibujar(d, x, y) {
      titulo(d, texto, x, y, ANCHO_UTIL);
      linea(d, linea1, x - PAD_X, y + hTitulo, ANCHO_UTIL, h, { tam: 9 });
    },
  };
}

/** N1 (spec 037, R-2): productividad hora por hora; una hora sin tickets va en gris. */
function medirHoras(doc: Doc, r: ReporteImprimible): BloquePdf {
  const texto = 'Productividad hora por hora';
  if (r.horas.filas.length === 0) return bloqueVacio(doc, 'N1', texto, SIN_TICKETS);
  const cuarto = ANCHO_UTIL / 4;
  const t = medirTabla(doc, [{ ancho: cuarto, align: 'left' }, { ancho: cuarto, align: 'right' }, { ancho: cuarto, align: 'right' }, { ancho: cuarto, align: 'right' }], ['Hora', 'Clientes', 'Tickets', 'Cobrado'], [
    ...r.horas.filas.map((f) => ({ celdas: [...f.celdas], estilo: f.vacia ? ('gris' as const) : undefined })),
    { celdas: r.horas.total, estilo: 'total' as const },
  ]);
  const hTitulo = altoTitulo(doc);
  const hNota = altoTexto(doc, r.horas.nota, ANCHO_UTIL, { tam: TAM_NOTA }, 2);
  const alto = hTitulo + altoTabla(t) + 3 + hNota;
  return {
    elemento: { tipo: 'bloque', id: 'N1', alto },
    dibujar(d, x, y) {
      titulo(d, texto, x, y, ANCHO_UTIL);
      const fin = dibujarTabla(d, t, x, y + hTitulo);
      parrafo(d, r.horas.nota, x, fin + 3, ANCHO_UTIL, hNota, { tam: TAM_NOTA, color: GRIS });
    },
  };
}

/** N2 (spec 037, R-1): columnas apiladas por forma de pago, una sola tira de todos los días del mes, antes de la tabla de recaudación. */
function medirGraficaRecaudacion(doc: Doc, r: ReporteImprimible): BloquePdf {
  const g = r.recaudacion.grafica;
  if (!g) return bloqueVacio(doc, 'N2', r.recaudacion.tituloGrafica, SIN_COBROS_MES);
  const hTitulo = altoTitulo(doc);
  const hLeyenda = 14;
  const hGrafica = 212;
  const alto = hTitulo + hLeyenda + hGrafica + altoNota(doc);
  return {
    elemento: { tipo: 'bloque', id: 'N2', alto },
    dibujar(d, x, y) {
      titulo(d, r.recaudacion.tituloGrafica, x, y, ANCHO_UTIL);
      const yl = y + hTitulo;
      linea(d, 'De abajo hacia arriba:', x - PAD_X, yl, 110, 10, { tam: 8, color: GRIS });
      let cx = x + 92;
      for (const m of g.metodos) {
        muestra(d, m.metodo, cx, yl + 1.5);
        linea(d, m.etiqueta, cx + 6, yl, 90, 10, { tam: 8 });
        fuente(d, false, 8);
        cx += 10 + d.widthOfString(m.etiqueta) + 16;
      }
      columnasDiarias(d, x, yl + hLeyenda, ANCHO_UTIL, hGrafica, g.datos.dias, { modo: 'total', hoy: g.datos.hoy, diasDelMes: g.datos.diasDelMes, izq: 40, arriba: 50 });
      nota(d, x, yl + hLeyenda + hGrafica, ANCHO_UTIL, NOTA_GRAFICA_RECAUDACION);
    },
  };
}

/** N3 (spec 037, R-4): gasto de cada día del mes, tabla (2/5) y columnas de % (3/5); la gráfica mide lo que la tabla, con 170 pt de mínimo. */
function medirGastoDiario(doc: Doc, r: ReporteImprimible): BloquePdf {
  const g = r.gastoDiario;
  if (!g.grafica) return bloqueVacio(doc, 'N3', g.titulo, SIN_GASTOS_MES);
  const hueco = 18;
  const anchoTabla = ((ANCHO_UTIL - hueco) * 2) / 5;
  const anchoGrafica = ANCHO_UTIL - hueco - anchoTabla;
  const t = medirTabla(doc, [{ ancho: anchoTabla * 0.25, align: 'center' }, { ancho: anchoTabla * 0.4, align: 'right' }, { ancho: anchoTabla * 0.35, align: 'right' }], ['Día', 'Gasto', '% del mes'], [
    ...g.filas.map((celdas, i) => ({ celdas, estilo: i === g.resaltada ? ('resaltada' as const) : undefined })),
    { celdas: g.total, estilo: 'total' as const },
  ]);
  const hTitulo = altoTitulo(doc);
  const hTabla = altoTabla(t);
  const hGrafica = Math.max(170, hTabla - 12);
  const hCuerpo = Math.max(hTabla, hGrafica + 12);
  const alto = hTitulo + hCuerpo + altoNota(doc);
  return {
    elemento: { tipo: 'bloque', id: 'N3', alto },
    dibujar(d, x, y) {
      titulo(d, g.titulo, x, y, ANCHO_UTIL);
      dibujarTabla(d, t, x, y + hTitulo);
      const gx = x + anchoTabla + hueco;
      columnasDiarias(d, gx, y + hTitulo, anchoGrafica, hGrafica, (g.grafica as NonNullable<typeof g.grafica>).dias, {
        modo: 'pct', hoy: (g.grafica as NonNullable<typeof g.grafica>).hoy, diasDelMes: (g.grafica as NonNullable<typeof g.grafica>).diasDelMes, izq: 0, arriba: 34,
      });
      nota(d, gx, y + hTitulo + hGrafica, anchoGrafica, NOTA_GRAFICA_GASTO);
      nota(d, x, y + hTitulo + hCuerpo, ANCHO_UTIL, `${NOTA_GASTO_DIARIO} ${NOTA_REDONDEO}`);
    },
  };
}

/** N4 (spec 037, R-3): un renglón por ticket; Titular y Meses hasta 2 líneas. */
function medirIngresos(doc: Doc, r: ReporteImprimible): BloquePdf {
  const texto = 'Ingresos del día';
  if (r.ingresos.filas.length === 0) return bloqueVacio(doc, 'N4', texto, SIN_TICKETS);
  const t = medirTabla(
    doc,
    [
      { ancho: 44, align: 'left' },
      { ancho: 40, align: 'left' },
      { ancho: 250, align: 'left', lineas: 2 },
      { ancho: ANCHO_UTIL - 494, align: 'left', lineas: 2 },
      { ancho: 80, align: 'left' },
      { ancho: 80, align: 'right' },
    ],
    ['Folio', 'Hora', 'Titular', 'Meses', 'Forma de pago', 'Importe'],
    [...r.ingresos.filas.map((celdas) => ({ celdas })), { celdas: r.ingresos.total, estilo: 'total' as const, abarca: 5 }],
  );
  return bloqueTabla(doc, 'N4', texto, t, r.ingresos.nota);
}

/** N6 (spec 037, R-6): reembolsos del día; sin ninguno el bloque no sale. */
function medirReembolsos(doc: Doc, r: ReporteImprimible): BloquePdf[] {
  if (r.reembolsos.length === 0) return [];
  const t = medirTabla(
    doc,
    [
      { ancho: 40, align: 'left' },
      { ancho: ANCHO_UTIL - 410, align: 'left', lineas: 2 },
      { ancho: 100, align: 'left', lineas: 2 },
      { ancho: 110, align: 'left', recortable: true },
      { ancho: 80, align: 'left' },
      { ancho: 80, align: 'right' },
    ],
    ['Hora', 'Concepto', 'Aprobó', 'Tickets', 'Método', 'Monto'],
    r.reembolsos.map((celdas) => ({ celdas })),
  );
  return [bloqueTabla(doc, 'N6', 'Devoluciones del día', t, NOTA_REEMBOLSOS, false)];
}

/** N8 (spec 043): dinero de tickets anulados que se usó o se perdió ese día; informativo, sin total. Sin ninguno el bloque no sale. */
function medirRetenido(doc: Doc, r: ReporteImprimible): BloquePdf[] {
  if (r.retenido.length === 0) return [];
  const t = medirTabla(
    doc,
    [{ ancho: 60, align: 'left' }, { ancho: 170, align: 'left' }, { ancho: 90, align: 'right' }, { ancho: 90, align: 'right' }, { ancho: ANCHO_UTIL - 410, align: 'left', lineas: 2 }],
    ['Ticket', 'Cobrado', 'Devuelto', 'Se quedó', 'Qué pasó'],
    r.retenido.map((celdas) => ({ celdas })),
  );
  return [bloqueTabla(doc, 'N8', 'Dinero que se quedó de tickets anulados', t, NOTA_RETENIDO, false)];
}

/** N9 (spec 052): anulados y cobrados de nuevo sin autorización y, debajo, por usuario con su Total; informativo. Sin ninguno el bloque no sale. */
function medirSinAutorizacion(doc: Doc, r: ReporteImprimible): BloquePdf[] {
  if (r.sinAutorizacion.filas.length === 0) return [];
  const t = medirTabla(
    doc,
    [
      { ancho: 40, align: 'left' },
      { ancho: 90, align: 'left', lineas: 2 },
      { ancho: ANCHO_UTIL - 600, align: 'left', lineas: 4 },
      { ancho: 150, align: 'left', lineas: 2 },
      { ancho: 70, align: 'right' },
      { ancho: 50, align: 'left' },
      { ancho: 70, align: 'right' },
      { ancho: 130, align: 'right', lineas: 2 },
    ],
    ['Hora', 'Usuario', 'Motivo', 'Anulado', 'Total', 'Nuevo', 'Total', 'Diferencia'],
    r.sinAutorizacion.filas.map((celdas) => ({ celdas })),
  );
  const u = medirTabla(
    doc,
    [{ ancho: 200, align: 'left', lineas: 2 }, { ancho: 60, align: 'right' }, { ancho: 100, align: 'right' }, { ancho: 100, align: 'right' }],
    ['Por usuario', 'Veces', 'Devuelto', 'Cobrado'],
    r.sinAutorizacion.totales.map((celdas, i, todas) => ({ celdas, ...(i === todas.length - 1 ? { estilo: 'total' as const } : {}) })),
  );
  return [bloqueTabla(doc, 'N9', 'Anulados y cobrados de nuevo sin autorización', t, false, false), bloqueTabla(doc, 'N9b', 'Por usuario', u, NOTA_SIN_AUTORIZACION)];
}

/** Tope de líneas del Motivo: 300 caracteres caben en 6 líneas con texto normal; 12 cubre hasta el peor caso (todo en mayúsculas anchas). */
const LINEAS_MOTIVO = 12;

/** N5 (spec 037, R-5): ajustes y cancelaciones del mes; el motivo nunca se corta (la fila crece lo que pida). */
function medirAjustes(doc: Doc, r: ReporteImprimible): BloquePdf {
  const texto = r.ajustes.titulo;
  if (r.ajustes.filas.length === 0) return bloqueVacio(doc, 'N5', texto, SIN_AJUSTES);
  const t = medirTabla(
    doc,
    [
      { ancho: 78, align: 'left' },
      { ancho: 56, align: 'left' },
      { ancho: 62, align: 'left' },
      { ancho: 94, align: 'left' },
      { ancho: 64, align: 'right' },
      { ancho: 64, align: 'right' },
      { ancho: 68, align: 'right' },
      { ancho: ANCHO_UTIL - 486, align: 'left', lineas: LINEAS_MOTIVO },
    ],
    ['Operación', 'Tipo', 'Fecha de la operación', 'Fecha y hora del ajuste', 'Importe anterior', 'Importe nuevo', 'Diferencia', 'Motivo'],
    r.ajustes.filas.map((celdas) => ({ celdas })),
  );
  return bloqueTabla(doc, 'N5', texto, t, NOTA_AJUSTES, false);
}

/** B4: recaudación diaria MTD, con la columna DÍA centrada en el encabezado, las celdas y el total (R-6). */
function medirRecaudacion(doc: Doc, r: ReporteImprimible): BloquePdf {
  const anchoDia = 60;
  const cifras = r.recaudacion.encabezados.length - 1;
  const resto = (ANCHO_UTIL - anchoDia) / cifras;
  const t = medirTabla(
    doc,
    [{ ancho: anchoDia, align: 'center' }, ...Array.from({ length: cifras }, () => ({ ancho: resto, align: 'right' as const }))],
    r.recaudacion.encabezados,
    [...r.recaudacion.filas.map((celdas, i) => ({ celdas, estilo: i === r.recaudacion.resaltada ? ('resaltada' as const) : undefined })), { celdas: r.recaudacion.total, estilo: 'total' as const }],
  );
  return bloqueTabla(doc, 'B4', r.recaudacion.titulo, t, true);
}

/** B5: tabla de gasto YTD por mes y, a su derecha, las columnas alineadas a la base de la tabla. */
function medirGastosYtd(doc: Doc, r: ReporteImprimible): BloquePdf {
  const hueco = 18;
  const anchoTabla = ((ANCHO_UTIL - hueco) * 2) / 5;
  const anchoGrafica = ANCHO_UTIL - hueco - anchoTabla;
  const t = medirTabla(doc, [{ ancho: anchoTabla * 0.4, align: 'left' }, { ancho: anchoTabla * 0.35, align: 'right' }, { ancho: anchoTabla * 0.25, align: 'right' }], ['Mes', 'Gasto', '% del año'], [
    ...r.gastosYtd.filas.map((f) => ({ celdas: [f.mes, f.gasto, f.porcentaje], estilo: f.sinDatos ? ('gris' as const) : undefined })),
    { celdas: r.gastosYtd.total, estilo: 'total' as const },
  ]);
  const hTitulo = altoTitulo(doc);
  const hTabla = altoTabla(t);
  const alto = hTitulo + hTabla + altoNota(doc);
  return {
    elemento: { tipo: 'bloque', id: 'B5', alto },
    dibujar(d, x, y) {
      titulo(d, r.gastosYtd.titulo, x, y, ANCHO_UTIL);
      dibujarTabla(d, t, x, y + hTitulo);
      const yBase = y + hTitulo + hTabla - 14;
      dibujarColumnas(d, x + anchoTabla + hueco, yBase, anchoGrafica, Math.max(0, hTabla - 46), r.gastosYtd.barras);
      nota(d, x, y + hTitulo + hTabla, ANCHO_UTIL);
    },
  };
}

/** B6: gastos del día (tabla paginable) o, si no hay, el título con una línea. */
function medirGastosDia(doc: Doc, r: ReporteImprimible): BloquePdf {
  const texto = 'Gastos del día';
  if (r.gastosDia.filas.length === 0) {
    const hTitulo = altoTitulo(doc);
    const h = altoLinea(doc, false, 9);
    return {
      elemento: { tipo: 'bloque', id: 'B6', alto: hTitulo + h },
      dibujar(d, x, y) {
        titulo(d, texto, x, y, ANCHO_UTIL);
        linea(d, 'Sin gastos registrados este día.', x - PAD_X, y + hTitulo, ANCHO_UTIL, h, { tam: 9 });
      },
    };
  }
  const fijas = 40 + 40 + 120 + 100 + 64 + 80;
  const t = medirTabla(
    doc,
    [
      { ancho: 40, align: 'right' },
      { ancho: 40, align: 'left' },
      { ancho: ANCHO_UTIL - fijas, align: 'left', multilinea: true },
      { ancho: 120, align: 'left', recortable: true },
      { ancho: 100, align: 'left', recortable: true },
      { ancho: 64, align: 'left' },
      { ancho: 80, align: 'right' },
    ],
    ['Folio', 'Hora', 'Concepto', 'Autorizó', 'Registró', 'Estado', 'Monto'],
    [
      ...r.gastosDia.filas.map((g) => ({ celdas: [...g.celdas], estilo: g.cancelado ? ('apagada' as const) : undefined })),
      { celdas: ['Total del día (sin cancelados)', r.gastosDia.total], estilo: 'total' as const, abarca: 6 },
    ],
  );
  return bloqueTabla(doc, 'B6', texto, t, false);
}

/** Los bloques del reporte en orden (B0..B6 y los N1..N6 de la spec 037), ya medidos sobre `doc`. */
export function bloquesDelReporte(doc: Doc, r: ReporteImprimible): BloquePdf[] {
  // Orden (spec 037, T-0 §6): resumen primero y listas al final. La gráfica de recaudación va antes de su tabla.
  return [
    medirEncabezado(doc, r), medirResultados(doc, r), medirFormaDePago(doc, r), medirDelDia(doc, r),
    medirHoras(doc, r), medirGraficaRecaudacion(doc, r), medirRecaudacion(doc, r), medirGastoDiario(doc, r), medirGastosYtd(doc, r),
    medirIngresos(doc, r), medirGastosDia(doc, r), ...medirReembolsos(doc, r), ...medirRetenido(doc, r), ...medirSinAutorizacion(doc, r), medirAjustes(doc, r),
  ];
}

export function planDe(bloques: readonly BloquePdf[], hoja: Hoja = A4): Pagina[] {
  return paginar(
    bloques.map((b) => b.elemento),
    { altoPagina: altoUtil(hoja), separacion: SEPARACION },
  );
}

export function nuevoDocumento(titulo: string, hoja: Hoja = A4): Doc {
  return new PDFDocument({
    size: hoja.tamano,
    layout: 'landscape',
    margins: { top: MARGEN.arriba, left: MARGEN.izquierda, right: MARGEN.derecha, bottom: MARGEN.abajo },
    bufferPages: true,
    compress: false,
    lang: 'es-MX',
    info: { Title: titulo, Author: 'Keyloop' },
  });
}

/**
 * Coloca los bloques según el plan de `paginar` y dibuja el pie en todas las páginas. Falla (sin dibujar nada) si el plan trae un
 * `desborda`. Devuelve el PDF completo.
 */
export function componer(doc: Doc, bloques: readonly BloquePdf[], pie: string, hoja: Hoja = A4): Promise<Buffer> {
  const plan = planDe(bloques, hoja);
  const desborda = plan.flatMap((p) => p.elementos).filter((c) => c.desborda);
  if (desborda.length > 0) {
    throw new Error(`El reporte no cabe en la página: ${desborda.map((c) => c.id).join(', ')} desborda (defecto de layout).`);
  }
  const trozos: Buffer[] = [];
  doc.on('data', (c: Buffer) => trozos.push(c));
  const listo = new Promise<Buffer>((ok, mal) => {
    doc.on('end', () => ok(Buffer.concat(trozos)));
    doc.on('error', mal);
  });
  const porId = new Map(bloques.map((b) => [b.elemento.id, b]));
  plan.forEach((pagina, i) => {
    // La primera página la crea pdfkit; las demás, solo porque el plan coloca algo en ellas.
    if (i > 0) doc.addPage();
    for (const c of pagina.elementos) (porId.get(c.id) as BloquePdf).dibujar(doc, MARGEN.izquierda, MARGEN.arriba + c.y, c);
  });

  const ancho = anchoUtil(hoja);
  const { start, count } = doc.bufferedPageRange();
  for (let i = start; i < start + count; i++) {
    doc.switchToPage(i);
    // El pie va dentro del margen inferior: sin esto pdfkit agregaría una hoja (la hoja en blanco del prompt 7).
    doc.page.margins.bottom = 0;
    raya(doc, MARGEN.izquierda, hoja.yPie, MARGEN.izquierda + ancho, hoja.yPie, 0.5, LINEA_FILA);
    const h = altoLinea(doc, false, 7.5);
    const numero = `Página ${i - start + 1} de ${count}`;
    fuente(doc, false, 7.5);
    const anchoNumero = doc.widthOfString(numero);
    linea(doc, pie, MARGEN.izquierda - PAD_X, hoja.yPie + 2, ancho - anchoNumero - 12 + PAD_X, h, { tam: 7.5, color: GRIS });
    linea(doc, numero, MARGEN.izquierda + ancho - anchoNumero - PAD_X, hoja.yPie + 2, anchoNumero + 2 * PAD_X, h, { tam: 7.5, color: GRIS, align: 'right' });
  }
  doc.end();
  return listo;
}

/** PDF A4 apaisado del reporte de cierre. */
export function renderizarReporte(r: ReporteImprimible): Promise<Buffer> {
  const doc = nuevoDocumento(r.info.titulo);
  return componer(doc, bloquesDelReporte(doc, r), r.pie);
}
