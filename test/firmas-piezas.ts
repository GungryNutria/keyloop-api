import PDFKit from 'pdfkit';
import { degrees, PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { inflateSync } from 'node:zlib';
import type { Trazo } from '../src/core/firma-pdf';

/** Piezas ficticias para las pruebas de firma (spec 045): PDF armados aquí y la lectura del texto que se les puso. */

export const TRAZO: Trazo = { ancho: 400, alto: 200, lineas: [[[20, 180], [20, 20]], [[20, 180], [380, 180]], [[60, 40], [120, 90], [200, 60]]] };
export const CAMPOS = [
  { tipo: 'firma', pagina: 2, x: 0.1, y: 0.7, ancho: 0.35, alto: 0.1 },
  { tipo: 'nombre', pagina: 2, x: 0.1, y: 0.82, ancho: 0.4, alto: 0.03 },
  { tipo: 'fecha', pagina: 2, x: 0.55, y: 0.7, ancho: 0.3, alto: 0.03 },
  { tipo: 'domicilio', pagina: 2, x: 0.55, y: 0.76, ancho: 0.35, alto: 0.04 },
  { tipo: 'atendio', pagina: 2, x: 0.55, y: 0.82, ancho: 0.3, alto: 0.03 },
];

export async function original(paginas = 2, texto = 'Reglamento ficticio', preparar?: (d: PDFDocument) => Promise<void> | void): Promise<Buffer> {
  const d = await PDFDocument.create();
  const fuente = await d.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= paginas; i++) d.addPage([612, 792]).drawText(`${texto}, hoja ${i}`, { x: 60, y: 700, size: 14, font: fuente });
  await preparar?.(d);
  return Buffer.from(await d.save());
}

const protegido = (): Promise<Buffer> =>
  new Promise((listo) => {
    const doc = new PDFKit({ userPassword: 'secreta' });
    const partes: Buffer[] = [];
    doc.on('data', (p: Buffer) => partes.push(p));
    doc.on('end', () => listo(Buffer.concat(partes)));
    doc.text('x');
    doc.end();
  });

/** Los que no se aceptan para firmar, con su código. */
export async function rechazados(): Promise<[string, Buffer][]> {
  return [
    ['PDF_CON_CONTRASENA', await protegido()],
    ['PDF_INVALIDO', Buffer.from('%PDF-1.7\nesto no es un documento\n%%EOF\n')],
    ['PDF_INVALIDO', Buffer.from('<html></html>')],
    ['PDF_CON_FORMULARIO', await original(1, 'x', (d) => void d.getForm().createTextField('nombre').addToPage(d.getPage(0)))],
    ['PDF_CON_FIRMA_DIGITAL', await original(1, 'x', (d) => {
      const firma = d.context.register(d.context.obj({ Type: 'Sig', Filter: 'Adobe.PPKLite', ByteRange: [0, 1, 2, 3] }));
      d.catalog.set(PDFName.of('AcroForm'), d.context.obj({ SigFlags: 3, Fields: [d.context.register(d.context.obj({ FT: 'Sig', V: firma }))] }));
    })],
    ['PDF_CON_SCRIPTS', await original(1, 'x', (d) => d.addJavaScript('x', 'app.alert(1)'))],
    ['PDF_CON_SCRIPTS', await original(1, 'x', (d) => d.catalog.set(PDFName.of('OpenAction'), d.context.obj({ S: 'Launch', F: 'x.exe' })))],
    ['PDF_DEMASIADAS_PAGINAS', await original(31)],
  ];
}

export async function hojaGirada(tamano: [number, number], giro: number, recorte: boolean): Promise<Buffer> {
  const d = await PDFDocument.create();
  const p = d.addPage(tamano);
  p.setRotation(degrees(giro));
  if (recorte) p.setCropBox(40, 60, tamano[0] - 100, tamano[1] - 150);
  return Buffer.from(await d.save());
}

/** El texto que dibujan los flujos del PDF, en su orden. */
export function textoDibujado(pdf: Buffer): string {
  const partes: string[] = [];
  for (const m of pdf.toString('latin1').matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
    let datos: string;
    try {
      datos = inflateSync(Buffer.from(m[1], 'latin1')).toString('latin1');
    } catch {
      datos = m[1];
    }
    for (const t of datos.matchAll(/<([0-9A-Fa-f]+)> Tj/g)) partes.push(new TextDecoder('windows-1252').decode(Buffer.from(t[1], 'hex')));
  }
  return partes.join('\n');
}
