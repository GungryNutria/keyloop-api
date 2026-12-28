import PDFDocument from 'pdfkit';
import { encajarTrazo, paraFuente, type Trazo } from '../core/firmas';
import { type Bloque, type EnLinea, leerMarkdown } from '../core/markdown';

/** El PDF de un documento firmado, o para firmar en papel (spec 045): logo, texto con los datos de la privada y, al final, el bloque de firma. */

export interface TextosFirma {
  nombre: string;
  /** Ya en la zona de la privada; vacío en papel: se escribe con pluma. */
  fecha: string;
  /** Vacío si no tiene casa registrada. */
  domicilio: string;
  atendio: string;
}

export interface DocumentoPorFirmar {
  titulo: string;
  version: string;
  borrador: boolean;
  /** El texto que se mostró, ya con los datos de la privada. */
  texto: string;
  /** SHA-256 de `texto`. */
  huella: string;
  /** PNG. */
  logo: Buffer | null;
  textos: TextosFirma;
  /** Nulo en papel. */
  trazo: Trazo | null;
  /** Lo que se acepta al firmar; va arriba de la firma, por si el bloque queda solo en su hoja. */
  declaracion: string;
}

const [ANCHO, ALTO, MARGEN, PIE] = [612, 792, 56, 34];
const UTIL = ANCHO - 2 * MARGEN;
const FONDO = ALTO - MARGEN - PIE;
const CUERPO = 10.5;
const TAMANOS = [16, 13, 11.5];
const [NORMAL, NEGRITA] = ['Helvetica', 'Helvetica-Bold'];
/** Lo que Helvetica puede escribir en un PDF (WinAnsi); lo demás saldría como otra letra, sin error. */
const JUEGO: ReadonlySet<number> = new Set([...new TextDecoder('windows-1252').decode(Uint8Array.from({ length: 224 }, (_, i) => i + 32))].map((c) => c.codePointAt(0) as number).filter((c) => c < 0x7f || c > 0x9f));

type Doc = PDFKit.PDFDocument;
interface Tramo {
  texto: string;
  negrita: boolean;
}

const tramos = (hijos: readonly EnLinea[], negrita = false): Tramo[] => hijos.flatMap((h) => (h.tipo === 'negrita' ? tramos(h.hijos, true) : [{ texto: paraFuente(h.texto, JUEGO), negrita }]));

/** Escribe tramos seguidos, normales y en negrita, desde la posición actual. */
function escribir(doc: Doc, partes: readonly Tramo[], x: number, ancho: number, tamano: number): void {
  const visibles = partes.filter((p) => p.texto !== '');
  doc.fontSize(tamano);
  visibles.forEach((p, i) => {
    const opciones = { width: ancho, lineGap: tamano * 0.18, continued: i < visibles.length - 1 };
    doc.font(p.negrita ? NEGRITA : NORMAL);
    if (i === 0) doc.text(p.texto, x, doc.y, opciones);
    else doc.text(p.texto, opciones);
  });
}

function alto(doc: Doc, partes: readonly Tramo[], ancho: number, tamano: number): number {
  return doc.font(partes.some((p) => p.negrita) ? NEGRITA : NORMAL).fontSize(tamano).heightOfString(partes.map((p) => p.texto).join('') || ' ', { width: ancho, lineGap: tamano * 0.18 });
}

/** Hoja nueva si no caben `necesario` puntos. */
function caben(doc: Doc, necesario: number): void {
  if (doc.y + necesario > FONDO) doc.addPage();
}

function dibujarBloque(doc: Doc, b: Bloque, x = MARGEN, ancho = UTIL): void {
  if (b.tipo === 'cita') {
    for (const hijo of b.bloques) dibujarBloque(doc, hijo, x + 14, ancho - 14);
    return;
  }
  if (b.tipo === 'lista') {
    b.elementos.forEach((e, i) => {
      const partes = tramos(e);
      caben(doc, Math.min(alto(doc, partes, ancho - 20, CUERPO), CUERPO * 3));
      const y = doc.y;
      const hoja = doc.bufferedPageRange().count;
      doc.font(NORMAL).fontSize(CUERPO).text(b.ordenada ? `${i + 1}.` : '•', x, y, { width: 18, lineBreak: false });
      doc.y = hoja === doc.bufferedPageRange().count ? y : doc.y;
      escribir(doc, partes, x + 20, ancho - 20, CUERPO);
      doc.y += 2;
    });
    doc.y += 6;
    return;
  }
  const titulo = b.tipo === 'titulo';
  const tamano = titulo ? TAMANOS[Math.min(b.nivel, TAMANOS.length) - 1] : CUERPO;
  const partes = tramos(b.hijos, titulo);
  // Un título no se queda solo al pie: baja con al menos dos renglones de lo que sigue.
  if (titulo) {
    if (doc.y > MARGEN) doc.y += 6;
    caben(doc, alto(doc, partes, ancho, tamano) + CUERPO * 3);
  }
  escribir(doc, partes, x, ancho, tamano);
  doc.y += titulo ? 4 : 7;
}

const CAJA = { ancho: 250, alto: 90 };

/** El bloque de firma completo en una sola hoja, por largos que sean los datos. */
function dibujarFirma(doc: Doc, d: DocumentoPorFirmar): void {
  const etiquetas: [string, string][] = [['Nombre completo', d.textos.nombre], ['Fecha y hora', d.textos.fecha], ['Domicilio', d.textos.domicilio], ['Atendió', d.textos.atendio]];
  const filas = etiquetas.map(([etiqueta, valor]) => {
    const texto = paraFuente(valor, JUEGO).trim();
    return { etiqueta, texto, alto: Math.max(CUERPO * 1.3, doc.font(NORMAL).fontSize(CUERPO).heightOfString(texto || ' ', { width: UTIL - 110 })) + 7 };
  });
  const total = 36 + CAJA.alto + 20 + filas.reduce((s, f) => s + f.alto, 0);
  caben(doc, total);
  doc.font(NEGRITA).fontSize(CUERPO).text(d.declaracion, MARGEN, doc.y + 12, { width: UTIL, lineBreak: false });
  let y = doc.y + 6;
  doc.lineWidth(0.8).strokeColor('#000000').moveTo(MARGEN, y + CAJA.alto).lineTo(MARGEN + CAJA.ancho, y + CAJA.alto).stroke();
  if (d.trazo) {
    const grueso = 1.4;
    doc.save().lineWidth(grueso).lineCap('round').lineJoin('round');
    for (const [inicio, ...resto] of encajarTrazo(d.trazo, CAJA.ancho - 20, CAJA.alto - 12)) {
      doc.moveTo(MARGEN + 10 + inicio[0], y + 4 + inicio[1]);
      for (const p of resto.length > 0 ? resto : [inicio]) doc.lineTo(MARGEN + 10 + p[0], y + 4 + p[1]);
      doc.stroke();
    }
    doc.restore();
  }
  y += CAJA.alto + 3;
  doc.font(NORMAL).fontSize(8.5).text('Firma', MARGEN, y, { width: CAJA.ancho, lineBreak: false });
  y += 17;
  for (const f of filas) {
    doc.font(NEGRITA).fontSize(CUERPO).text(f.etiqueta, MARGEN, y, { width: 105, lineBreak: false });
    if (f.texto) doc.font(NORMAL).fontSize(CUERPO).text(f.texto, MARGEN + 110, y, { width: UTIL - 110 });
    // En papel la fecha se escribe a mano.
    else if (!d.trazo && f.etiqueta === 'Fecha y hora') doc.lineWidth(0.5).moveTo(MARGEN + 110, y + CUERPO).lineTo(MARGEN + 300, y + CUERPO).stroke();
    y += f.alto;
  }
  doc.y = y;
}

export function generarDocumento(d: DocumentoPorFirmar): Promise<{ pdf: Buffer; paginas: number }> {
  return new Promise((listo, mal) => {
    const doc = new PDFDocument({ size: 'LETTER', margins: { top: MARGEN, left: MARGEN, right: MARGEN, bottom: MARGEN + PIE }, bufferPages: true, compress: false, info: { Title: d.titulo } });
    const partes: Buffer[] = [];
    let paginas = 0;
    doc.on('data', (p: Buffer) => partes.push(p));
    doc.on('end', () => listo({ pdf: Buffer.concat(partes), paginas }));
    doc.on('error', mal);
    try {
      if (d.logo) {
        doc.image(d.logo, (ANCHO - 150) / 2, MARGEN, { fit: [150, 60], align: 'center' });
        doc.y = MARGEN + 72;
      }
      for (const b of leerMarkdown(d.texto)) dibujarBloque(doc, b);
      dibujarFirma(doc, d);
      paginas = doc.bufferedPageRange().count;
      for (let i = 0; i < paginas; i++) {
        doc.switchToPage(i);
        // El pie va en el margen: sin esto, pdfkit abriría otra hoja.
        doc.page.margins.bottom = 0;
        const pie = `${d.borrador ? 'BORRADOR · ' : ''}${d.titulo} · Versión ${d.version} · Huella ${d.huella.slice(0, 16)}`;
        doc.font(NORMAL).fontSize(8).fillColor('#444444').text(pie, MARGEN, ALTO - PIE - 12, { width: UTIL - 90, lineBreak: false });
        doc.text(`Página ${i + 1} de ${paginas}`, ANCHO - MARGEN - 90, ALTO - PIE - 12, { width: 90, align: 'right', lineBreak: false });
        doc.fillColor('#000000');
      }
      doc.end();
    } catch (e) {
      mal(e);
    }
  });
}
