import {
  concatTransformationMatrix, LineCapStyle, LineJoinStyle, lineTo, moveTo, PDFArray, PDFDict, PDFDocument, type PDFFont, PDFName, type PDFObject, type PDFPage, PDFStream, popGraphicsState,
  pushGraphicsState, setLineCap, setLineJoin, setLineWidth, setStrokingGrayscaleColor, StandardFonts, stroke,
} from 'pdf-lib';
import { ajustarTexto, type Caja, type CampoFirma, type CampoTexto, encajarTrazo, hojaVisible, INTERLINEA, matrizVisible, MAX_PAGINAS, paraFuente, type Trazo } from '../core/firma-pdf';

/** El único archivo que usa `pdf-lib` (spec 045): revisa el PDF que se va a firmar y le pone la firma y los datos encima, sin tocar lo demás. */

export type RechazoOriginal = 'PDF_CON_CONTRASENA' | 'PDF_INVALIDO' | 'PDF_CON_FIRMA_DIGITAL' | 'PDF_CON_SCRIPTS' | 'PDF_CON_FORMULARIO' | 'PDF_DEMASIADAS_PAGINAS';
export type Hoja = { ancho: number; alto: number };
export type TextosFirma = Record<CampoTexto, string>;

const cargar = (datos: Buffer): Promise<PDFDocument> => PDFDocument.load(datos, { updateMetadata: false, throwOnInvalidObject: true });

/** Las hojas como se ven, en puntos; o por qué el PDF no sirve para firmarse. Nunca se intenta quitarle lo que estorba. */
export async function revisarOriginal(datos: Buffer): Promise<{ hojas: Hoja[] } | { rechazo: RechazoOriginal }> {
  try {
    const doc = await cargar(datos);
    const rechazo = contenidoNoAdmitido(doc);
    if (rechazo) return { rechazo };
    const paginas = doc.getPages();
    if (paginas.length === 0) return { rechazo: 'PDF_INVALIDO' };
    if (paginas.length > MAX_PAGINAS) return { rechazo: 'PDF_DEMASIADAS_PAGINAS' };
    const hojas = paginas.map((p) => hojaVisible(caja(p), p.getRotation().angle));
    if (hojas.some((h) => !(h.ancho > 0 && h.alto > 0))) return { rechazo: 'PDF_INVALIDO' };
    // Que se pueda volver a escribir: así no falla el día que alguien firme.
    await doc.save({ updateFieldAppearances: false });
    return { hojas };
  } catch (e) {
    // `EncryptedPDFError` se compila a ES5 y pierde su clase: solo queda el mensaje.
    return { rechazo: e instanceof Error && /is encrypted/i.test(e.message) ? 'PDF_CON_CONTRASENA' : 'PDF_INVALIDO' };
  }
}

const n = (x: string): PDFName => PDFName.of(x);
const ACCIONES = ['JavaScript', 'Launch', 'SubmitForm', 'ImportData', 'GoToE', 'Rendition'].map(n);

/** Recorre todos los objetos: una firma digital dejaría de valer al agregar otra, y un script o un formulario podría cambiar lo que se firmó. */
function contenidoNoAdmitido(doc: PDFDocument): RechazoOriginal | null {
  let [firma, script, formulario] = [doc.catalog.has(n('Perms')), false, false];
  const revisar = (o: PDFObject | undefined): void => {
    if (o instanceof PDFStream) return revisar(o.dict);
    if (o instanceof PDFArray) return o.asArray().forEach(revisar);
    if (!(o instanceof PDFDict)) return;
    const es = (llave: string, ...valores: string[]): boolean => valores.some((v) => o.get(n(llave)) === n(v));
    firma ||= es('Type', 'Sig', 'DocTimeStamp') || es('FT', 'Sig') || o.has(n('ByteRange'));
    script ||= o.has(n('JS')) || o.has(n('JavaScript')) || o.has(n('AA')) || ACCIONES.includes(o.get(n('S')) as PDFName);
    formulario ||= o.has(n('XFA')) || es('Subtype', 'Widget') || o.has(n('FT'));
    for (const [, v] of o.entries()) revisar(v);
  };
  for (const [, o] of doc.context.enumerateIndirectObjects()) revisar(o);
  return firma ? 'PDF_CON_FIRMA_DIGITAL' : script ? 'PDF_CON_SCRIPTS' : formulario ? 'PDF_CON_FORMULARIO' : null;
}

/** Lo que se ve de la hoja antes de girarla: el recorte dentro de la hoja. */
function caja(p: PDFPage): Caja {
  const [m, c] = [p.getMediaBox(), p.getCropBox()];
  const [x0, y0] = [Math.max(m.x, c.x), Math.max(m.y, c.y)];
  return { x: x0, y: y0, ancho: Math.min(m.x + m.width, c.x + c.width) - x0, alto: Math.min(m.y + m.height, c.y + c.height) - y0 };
}

/** El mismo PDF con el trazo y los textos en sus recuadros. La vista previa y la firma usan esto mismo. */
export async function estampar(original: Buffer, campos: readonly CampoFirma[], trazo: Trazo, textos: TextosFirma): Promise<Buffer> {
  const doc = await cargar(original);
  const fuente = await doc.embedFont(StandardFonts.Helvetica);
  const juego = new Set(fuente.getCharacterSet());
  const paginas = doc.getPages();
  for (const c of campos) {
    const p = paginas[c.pagina - 1];
    const giro = p.getRotation().angle;
    const hoja = hojaVisible(caja(p), giro);
    const r: Caja = { x: c.x * hoja.ancho, y: hoja.alto - (c.y + c.alto) * hoja.alto, ancho: c.ancho * hoja.ancho, alto: c.alto * hoja.alto };
    p.pushOperators(pushGraphicsState(), concatTransformationMatrix(...matrizVisible(caja(p), giro)));
    if (c.tipo === 'firma') dibujarTrazo(p, trazo, r);
    else dibujarTexto(p, fuente, paraFuente(textos[c.tipo], juego), r);
    p.pushOperators(popGraphicsState());
  }
  return Buffer.from(await doc.save({ updateFieldAppearances: false }));
}

function dibujarTrazo(p: PDFPage, trazo: Trazo, r: Caja): void {
  const grueso = Math.min(1.4, r.alto * 0.04);
  p.pushOperators(setLineWidth(grueso), setLineCap(LineCapStyle.Round), setLineJoin(LineJoinStyle.Round), setStrokingGrayscaleColor(0));
  // La mitad del grueso queda fuera de la línea: se descuenta para que la tinta no se salga del recuadro.
  const punto = ([x, y]: readonly [number, number]) => [r.x + grueso / 2 + x, r.y + grueso / 2 + y] as const;
  for (const [inicio, ...resto] of encajarTrazo(trazo, r.ancho - grueso, r.alto - grueso)) {
    p.pushOperators(moveTo(...punto(inicio)), ...(resto.length > 0 ? resto : [inicio]).map((q) => lineTo(...punto(q))), stroke());
  }
}

function dibujarTexto(p: PDFPage, fuente: PDFFont, texto: string, r: Caja): void {
  if (texto === '') return;
  const { tamano, lineas } = ajustarTexto(texto, r.ancho, r.alto, (t, x) => fuente.widthOfTextAtSize(t, x));
  const paso = tamano * INTERLINEA;
  // Centrado a lo alto; la línea base va cerca del pie de cada renglón.
  const arriba = r.y + r.alto - (r.alto - paso * lineas.length) / 2;
  lineas.forEach((l, i) => p.drawText(l, { x: r.x, y: arriba - paso * i - tamano * 0.88, size: tamano, font: fuente }));
}
