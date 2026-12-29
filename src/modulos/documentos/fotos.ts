import sharp, { type Sharp } from 'sharp';

/** Fotos de un documento a un solo PDF (spec 045, G2). Todo en memoria: una foto de una identificación nunca toca el disco del servidor. */

export const LADO_FOTO = 2_000;
/** Las cámaras de 48 MP pasan; una imagen que dice medir más (bomba de descompresión) no se decodifica. */
const MAX_PIXELES = 50_000_000;
/**
 * Un JPEG normal se reduce mientras se lee; lo demás ocupa mucho más y por eso tiene su tope y se convierte de uno en uno, entre todas las subidas:
 * - un JPEG progresivo o un PNG entrelazado ocupa la imagen entera (202 MB con 48 MP). Con 16 MP, tres subidas tumbaban la API de 384 MB. Las cámaras no
 *   los generan y lo que reducen las aplicaciones de mensajes ronda 2 MP;
 * - un PNG o un WebP de 48 MP ocupa unos 130 MB: tres a la vez, 408.
 * `perf/memoria-fotos.ts` mide siempre el máximo que se acepta.
 */
export const MAX_PIXELES_PROGRESIVA = 4_000_000;
export const MAX_PIXELES_PNG_WEBP = 24_000_000;
let pesadas: Promise<unknown> = Promise.resolve();
const FORMATOS = ['jpeg', 'png', 'webp'];
/** Carta, en puntos, con un margen de media pulgada. */
const [CORTO, LARGO, MARGEN] = [612, 792, 36];

export interface FotoLista {
  jpeg: Buffer;
  ancho: number;
  alto: number;
}

/** La foto derecha, de a lo más 2,000 px por lado y sin metadatos (cámara, fecha ni ubicación); nulo si no es una foto que se pueda leer. */
export async function prepararFoto(original: Buffer): Promise<FotoLista | null> {
  try {
    const imagen = sharp(original, { limitInputPixels: MAX_PIXELES, sequentialRead: true });
    const { format, isProgressive, width, height } = await imagen.metadata();
    if (!FORMATOS.includes(format ?? '')) return null;
    if (format === 'jpeg' && !isProgressive) return await convertir(imagen);
    if (width * height > (isProgressive ? MAX_PIXELES_PROGRESIVA : MAX_PIXELES_PNG_WEBP)) return null;
    const turno = pesadas.then(() => convertir(imagen));
    pesadas = turno.catch(() => undefined);
    return await turno;
  } catch {
    return null;
  }
}

async function convertir(imagen: Sharp): Promise<FotoLista> {
  // Sin `keepMetadata`, sharp no copia nada del original; `rotate()` aplica la orientación antes de perderla.
  const { data, info } = await imagen
    .rotate()
    .resize(LADO_FOTO, LADO_FOTO, { fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#ffffff' })
    .toColourspace('srgb')
    .jpeg({ quality: 80 })
    .toBuffer({ resolveWithObject: true });
  return { jpeg: data, ancho: info.width, alto: info.height };
}

/**
 * Una página carta por foto, en el orden en que llegaron, acostada si la foto lo está. pdfkit se carga aquí y no al importar el archivo: el alta
 * (`TitularesService`, spec 050) llega a este módulo y sus pruebas unitarias no pueden cargar pdfkit (fontkit es ESM).
 */
export async function fotosAPdf(fotos: readonly FotoLista[]): Promise<Buffer> {
  const { default: PDFDocument } = await import('pdfkit');
  return new Promise((listo, mal) => {
    const doc = new PDFDocument({ autoFirstPage: false, info: { Title: 'Documento' } });
    const partes: Buffer[] = [];
    doc.on('data', (p: Buffer) => partes.push(p));
    doc.on('end', () => listo(Buffer.concat(partes)));
    doc.on('error', mal);
    for (const f of fotos) {
      const [ancho, alto] = f.ancho > f.alto ? [LARGO, CORTO] : [CORTO, LARGO];
      doc.addPage({ size: [ancho, alto], margin: 0 });
      doc.image(f.jpeg, MARGEN, MARGEN, { fit: [ancho - 2 * MARGEN, alto - 2 * MARGEN], align: 'center', valign: 'center' });
    }
    doc.end();
  });
}
