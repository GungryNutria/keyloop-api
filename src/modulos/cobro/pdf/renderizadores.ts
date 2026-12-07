import PDFDocument from 'pdfkit';
import type { TicketImprimible } from './ticket-imprimible';

interface Perfil {
  ancho: number;
  /** Alto fijo (carta); en 80 mm se calcula según el contenido. */
  alto: number | null;
  margen: number;
  titulo: number;
  texto: number;
  logoAncho: number;
  logoAlto: number;
  marcaAnulado: number;
}

const CARTA: Perfil = { ancho: 612, alto: 792, margen: 54, titulo: 18, texto: 10, logoAncho: 180, logoAlto: 70, marcaAnulado: 90 };
const MM80: Perfil = { ancho: 226.77, alto: null, margen: 10, titulo: 11, texto: 8, logoAncho: 150, logoAlto: 56, marcaAnulado: 34 };

/** Renderizador `carta` y renderizador `80mm`: mismo dibujo con perfil distinto (PDFKit). */
export function renderizar(t: TicketImprimible): Promise<Buffer> {
  const p = t.formato === 'carta' ? CARTA : MM80;
  // En 80 mm el alto sale del contenido: una estimación generosa (el rollo se corta al terminar).
  const alto = p.alto ?? 330 + t.lineas.length * 26 + (t.logo ? p.logoAlto + 10 : 0) + ((t.observaciones?.length ?? 0) + (t.agradecimiento?.length ?? 0) + (t.publicidad?.length ?? 0)) / 2;
  const doc = new PDFDocument({ size: [p.ancho, alto], margin: p.margen, compress: false, info: { Title: `Ticket ${t.folio ?? ''} · InnovAccess`, Author: t.privada, CreationDate: t.creadoEn, ModDate: t.creadoEn } });
  const trozos: Buffer[] = [];
  doc.on('data', (c: Buffer) => trozos.push(c));
  const listo = new Promise<Buffer>((ok) => doc.on('end', () => ok(Buffer.concat(trozos))));

  const x = p.margen;
  const ancho = p.ancho - 2 * p.margen;
  const centro = (txt: string, tam: number, negrita = false) => {
    doc.font(negrita ? 'Helvetica-Bold' : 'Helvetica').fontSize(tam).text(txt, x, doc.y, { width: ancho, align: 'center' });
  };
  const fila = (izq: string, der: string, negrita = false) => {
    doc.font(negrita ? 'Helvetica-Bold' : 'Helvetica').fontSize(p.texto);
    const anchoDer = doc.widthOfString(der) + 6;
    const y = doc.y;
    const h = doc.heightOfString(izq, { width: ancho - anchoDer });
    doc.text(izq, x, y, { width: ancho - anchoDer });
    doc.text(der, x, y, { width: ancho, align: 'right' });
    doc.y = y + Math.max(h, doc.currentLineHeight());
  };
  const linea = () => {
    doc.moveTo(x, doc.y + 2).lineTo(x + ancho, doc.y + 2).lineWidth(0.5).stroke();
    doc.y += 8;
  };

  if (t.logo) {
    doc.image(t.logo, x + (ancho - p.logoAncho) / 2, doc.y, { fit: [p.logoAncho, p.logoAlto], align: 'center' });
    doc.y += p.logoAlto + 6;
  }
  centro(t.privada, p.titulo, true);
  centro(`Ticket No. ${t.folio ?? 'en espera'}`, p.texto + 2, true);
  centro(t.fecha, p.texto);
  doc.moveDown(0.5);

  doc.font('Helvetica').fontSize(p.texto);
  doc.text(`Titular: ${t.titular.nombre}`, x, doc.y, { width: ancho });
  if (t.titular.domicilio) doc.text(`Domicilio: ${t.titular.domicilio}`, x, doc.y, { width: ancho });
  if (t.titular.telefono) doc.text(`Teléfono: ${t.titular.telefono}`, x, doc.y, { width: ancho });
  doc.text(`Método de pago: ${t.metodo}${t.referencia ? ` (ref. ${t.referencia})` : ''}`, x, doc.y, { width: ancho });
  doc.text(`TAGs en el ticket: ${t.numeroDeTags}`, x, doc.y, { width: ancho });
  linea();

  for (const l of t.lineas) fila(`${l.concepto}  ${l.detalle}`, l.importe);
  linea();
  fila('Subtotal', t.subtotal);
  if (t.ajuste) fila('Ajuste', t.ajuste);
  if (t.descuento) fila('Descuento', `-${t.descuento}`);
  if (t.extras) fila('Conceptos de venta', t.extras);
  fila('Subtotal sin IVA', t.subtotalSinIva);
  if (t.iva) fila(`IVA (${t.ivaTasa})`, t.iva);
  fila('TOTAL', t.total, true);
  linea();

  doc.font('Helvetica').fontSize(p.texto);
  if (t.observaciones) doc.text(`Observaciones: ${t.observaciones}`, x, doc.y, { width: ancho });
  doc.text(`Atendió: ${t.cajero}`, x, doc.y, { width: ancho });
  doc.moveDown(0.8);
  if (t.agradecimiento) centro(t.agradecimiento, p.texto);
  if (t.publicidad) {
    doc.moveDown(0.5);
    centro(t.publicidad, p.texto - 1);
  }

  if (t.anulado) {
    doc.save();
    doc.rotate(-30, { origin: [p.ancho / 2, alto / 3] });
    doc.fillColor('#cc0000').opacity(0.35).font('Helvetica-Bold').fontSize(p.marcaAnulado).text('ANULADO', 0, alto / 3 - p.marcaAnulado / 2, { width: p.ancho, align: 'center' });
    doc.restore();
  }
  doc.end();
  return listo;
}
