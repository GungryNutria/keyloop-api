import PDFDocument from 'pdfkit';
import type { TicketImprimible } from './ticket-imprimible';

interface Perfil {
  ancho: number;
  /** Alto fijo (carta); en 80 mm se calcula según el contenido. */
  alto: number | null;
  margen: number;
  texto: number;
  titulo: number;
  /** Folio y total: lo más grande del ticket (FX-9.2). */
  grande: number;
  pad: number;
  hueco: number;
  /** Fracción del ancho para la columna de etiquetas. */
  etiquetas: number;
  logoAncho: number;
  casilla: number;
  /** Spec 034: tamaño del periodo (centrado); el «Cubre del…» va 4 pt más chico. */
  periodo: number;
  grosor: number;
  grosorFuerte: number;
}

// 80 mm: 72 mm útiles (204.09 pt) en un papel de 80 mm (226.77 pt). Texto de 9 pt o más (AC-UX-18).
const MM80: Perfil = { ancho: 226.77, alto: null, margen: 11.34, texto: 9, titulo: 11.5, grande: 20, pad: 4, hueco: 3.5, etiquetas: 0.4, logoAncho: 136, casilla: 9.5, periodo: 16, grosor: 1, grosorFuerte: 2.5 };
const CARTA: Perfil = { ancho: 612, alto: 792, margen: 40, texto: 10.5, titulo: 13.5, grande: 23, pad: 4, hueco: 3.5, etiquetas: 0.3, logoAncho: 180, casilla: 11, periodo: 20, grosor: 1, grosorFuerte: 2.5 };

const NEGRO = '#000000';
const BLANCO = '#ffffff';

/**
 * Dibuja el ticket de FX-9 (11 bloques) con PDFKit. Solo negro y blanco: sin grises, tramas ni degradados (RNF-7).
 * Devuelve el `y` final para que `renderizar` ajuste el alto del rollo.
 */
function dibujar(doc: PDFKit.PDFDocument, t: TicketImprimible, p: Perfil): number {
  const x = p.margen;
  const w = p.ancho - 2 * p.margen;
  const wEtiqueta = w * p.etiquetas;
  const xCaja = x + wEtiqueta;
  const wCaja = w - wEtiqueta;
  let y = p.margen;

  const fuente = (negrita: boolean, tam: number) => doc.font(negrita ? 'Helvetica-Bold' : 'Helvetica').fontSize(tam);
  const alto = (txt: string, tam: number, negrita: boolean, ancho: number) => fuente(negrita, tam).heightOfString(txt, { width: ancho });
  /** Reduce el tamaño de una cifra hasta que cabe en una línea (nunca por debajo del texto normal). */
  const ajustar = (txt: string, tam: number, ancho: number, negrita = true) => {
    let s = tam;
    while (s > p.texto + 1 && fuente(negrita, s).widthOfString(txt) > ancho) s -= 0.5;
    return s;
  };

  const texto = (txt: string, tam: number, negrita: boolean, opciones: { x?: number; ancho?: number; align?: 'left' | 'center' | 'right'; color?: string } = {}) => {
    const ancho = opciones.ancho ?? w;
    fuente(negrita, tam).fillColor(opciones.color ?? NEGRO);
    doc.text(txt, opciones.x ?? x, y, { width: ancho, align: opciones.align ?? 'left', lineBreak: true });
    y += alto(txt, tam, negrita, ancho);
    doc.fillColor(NEGRO);
  };

  /** Recuadro con borde sólido; devuelve su alto. `relleno` lo pinta de negro (texto blanco). */
  // PDFKit deja bajo la última línea un espacio (lineGap) de ~0.24 del tamaño: se descuenta para que el valor quede centrado.
  const HOLGURA = 0.24;
  /** Aire a los lados: el borde grueso se dibuja hacia adentro y la cifra del total deja 6 pt entre ella y el borde interior. */
  const padX = (o: { pad?: number; grosor?: number }) => (o.pad ?? p.pad) + (o.grosor && o.grosor > p.grosor ? o.grosor - p.grosor + 3.5 : 0);
  const medir = (txt: string, o: { tam?: number; negrita?: boolean; pad?: number; grosor?: number }, cw: number) => {
    const tam = o.tam ?? p.texto;
    const px = padX(o);
    const py = o.pad ?? p.pad;
    return { tam, px, py, h: alto(txt, tam, !!o.negrita, cw - 2 * px) - HOLGURA * tam + 2 * py };
  };
  const caja = (cx: number, cw: number, txt: string, o: { tam?: number; negrita?: boolean; align?: 'left' | 'center' | 'right'; grosor?: number; relleno?: boolean; pad?: number } = {}) => {
    const { tam, px, py, h } = medir(txt, o, cw);
    if (o.relleno) {
      doc.rect(cx, y, cw, h).fill(NEGRO);
    } else {
      const g = o.grosor ?? p.grosor;
      doc.lineWidth(g).strokeColor(NEGRO).rect(cx + g / 2, y + g / 2, cw - g, h - g).stroke();
    }
    fuente(!!o.negrita, tam).fillColor(o.relleno ? BLANCO : NEGRO).text(txt, cx + px, y + py, { width: cw - 2 * px, align: o.align ?? 'left' });
    doc.fillColor(NEGRO);
    return h;
  };

  /** Etiqueta a la izquierda y valor en una caja con borde a la derecha. */
  const campo = (etiqueta: string, valor: string, o: { tam?: number; negrita?: boolean; align?: 'left' | 'center' | 'right'; grosor?: number; relleno?: boolean; etiquetaNegrita?: boolean; etiquetaTam?: number } = {}) => {
    const hCaja = medir(valor, o, wCaja).h;
    const tamEtiqueta = o.etiquetaTam ?? p.texto;
    const hEtiqueta = alto(etiqueta, tamEtiqueta, !!o.etiquetaNegrita, wEtiqueta - 4) - HOLGURA * tamEtiqueta;
    const h = Math.max(hCaja, hEtiqueta);
    fuente(!!o.etiquetaNegrita, tamEtiqueta).fillColor(NEGRO).text(etiqueta, x, y + (h - hEtiqueta) / 2, { width: wEtiqueta - 4 });
    const yCaja = y + (h - hCaja) / 2;
    const guardada = y;
    y = yCaja;
    caja(xCaja, wCaja, valor, o);
    y = guardada + h + p.hueco;
  };

  const separador = () => {
    y += 1;
    doc.lineWidth(p.grosor).strokeColor(NEGRO).dash(4, { space: 3 }).moveTo(x, y).lineTo(x + w, y).stroke().undash();
    y += p.hueco + 3;
  };

  const casilla = (cx: number, cy: number, marcada: boolean) => {
    const s = p.casilla;
    if (marcada) {
      doc.rect(cx, cy, s, s).fill(NEGRO);
      const m = s * 0.25;
      doc.lineWidth(1.6).strokeColor(BLANCO).moveTo(cx + m, cy + m).lineTo(cx + s - m, cy + s - m).moveTo(cx + s - m, cy + m).lineTo(cx + m, cy + s - m).stroke();
    } else {
      doc.lineWidth(p.grosor).strokeColor(NEGRO).rect(cx + p.grosor / 2, cy + p.grosor / 2, s - p.grosor, s - p.grosor).stroke();
    }
    doc.strokeColor(NEGRO);
  };

  // 1. Logo (o "InnovAccess" en negritas si no hay) y título
  if (t.logo) {
    // Los logos se guardan siempre como PNG: el ancho y el alto están en el encabezado IHDR.
    const [ancho, altoImg] = [t.logo.readUInt32BE(16), t.logo.readUInt32BE(20)];
    const lw = Math.min(p.logoAncho, ancho);
    const lh = (lw * altoImg) / ancho;
    doc.image(t.logo, x + (w - lw) / 2, y, { width: lw });
    y += lh + 3;
  } else {
    texto('InnovAccess', p.titulo + 6, true, { align: 'center' });
    texto('CONTROL DE ACCESO', p.texto, true, { align: 'center' });
    y += 2;
  }
  texto(t.titulo, p.titulo, true, { align: 'center' });
  texto(`Privada: ${t.privada}`, p.texto + 1, false, { align: 'center' });
  y += p.hueco + 2;

  // 2. ANULADO, fecha y hora, folio (y, spec 040, el ticket al que sustituye)
  if (t.anulado) {
    const ancho = w * 0.67;
    const tam = p.grande;
    const h = caja(x + (w - ancho) / 2, ancho, 'ANULADO', { tam, negrita: true, align: 'center', grosor: p.grosorFuerte });
    y += h + p.hueco + 2;
  }
  campo('Fecha y hora', t.fecha);
  const folio = t.folio === null ? 'EN ESPERA' : String(t.folio);
  campo('Folio', folio, { relleno: true, negrita: true, align: 'center', tam: ajustar(folio, p.grande, wCaja - 2 * p.pad - 2), etiquetaNegrita: true, etiquetaTam: p.texto + 1 });
  if (t.sustituyeFolio !== null) campo('Sustituye al ticket', String(t.sustituyeFolio), { align: 'center', negrita: true });
  if (t.sustituidoPorFolio !== null) campo('Sustituido por el ticket', String(t.sustituidoPorFolio), { align: 'center', negrita: true });

  if (t.leyenda !== null) y += caja(x, w, t.leyenda, { negrita: true, align: 'center', pad: p.pad + 2, tam: p.texto + 1 }) + p.hueco; // spec 042

  // 3. Datos del titular
  for (const d of t.datos) campo(d.etiqueta, d.valor);
  separador();

  // 4 y 5. Método, TAGs, anualidad, periodo (o ciclo)
  if (t.metodo !== null) campo('Método de pago', t.metodo);
  if (t.numeroDeTags > 0) campo(`TAGs que ${t.verbo}`, String(t.numeroDeTags)); // un porta tag suelto no lleva TAGs
  if (t.anualidad !== null) {
    const h = Math.max(p.casilla, alto('Anualidad', p.texto, false, wEtiqueta));
    fuente(false, p.texto).text('Anualidad', x, y + (h - alto('Anualidad', p.texto, false, wEtiqueta)) / 2, { width: wEtiqueta });
    casilla(xCaja, y + (h - p.casilla) / 2, t.anualidad);
    y += h + p.hueco;
  }
  for (const c of t.ciclo) campo(c.etiqueta, c.valor);
  if (t.periodo) {
    // Spec 034 (R2, R3): sin cuadrícula; el periodo y «Cubre del … al …» van centrados y grandes, ajustados a una línea sin desbordar.
    y += 2;
    texto(t.periodo.texto, ajustar(t.periodo.texto, p.periodo, w), true, { align: 'center' });
    if (t.cubre) {
      y += 1;
      texto(t.cubre, ajustar(t.cubre, p.periodo - 4, w, false), false, { align: 'center' });
    }
    y += p.hueco + 2;
  }

  // 6. Importes y total
  for (const i of t.importes) campo(i.etiqueta, i.valor, { align: 'right' });
  const tamTotal = ajustar(t.total, p.grande, wCaja - 2 * padX({ grosor: p.grosorFuerte }) - 2);
  campo('Total', t.total, { align: 'right', negrita: true, tam: tamTotal, grosor: p.grosorFuerte, etiquetaNegrita: true, etiquetaTam: p.texto + 3 });
  for (const b of t.bajoTotal) campo(b.etiqueta, b.valor, { align: 'right', negrita: b.negrita, etiquetaNegrita: b.negrita }); // spec 043
  // Spec 025: el cargo por servicio va después del Total (no es un importe del ticket) y luego lo que pagó el residente.
  if (t.cargoServicio) {
    campo('Cargo por servicio en línea', t.cargoServicio.cargo, { align: 'right' });
    campo('Total pagado', t.cargoServicio.totalPagado, { align: 'right', negrita: true, etiquetaNegrita: true });
  }

  // 7. Tarjetas que paga
  if (t.tarjetas.length > 0) {
    texto(`Tarjetas que ${t.verbo}`, p.texto, false);
    y += 1;
    y += caja(x, w, t.tarjetas.join('\n'), { pad: p.pad + 1 }) + p.hueco;
  }

  // 8. Observaciones
  if (t.observaciones.length > 0) {
    texto('Observaciones', p.texto, false);
    y += 1;
    y += caja(x, w, t.observaciones.join('\n'), { pad: p.pad + 1 }) + p.hueco;
  }
  separador();

  // 9. Agradecimiento y teléfono de emergencia
  if (t.agradecimiento !== null) texto(t.agradecimiento, p.texto + 1, true, { align: 'center' });
  y += 1;
  if (t.emergencia) {
    texto('Si tienes una EMERGENCIA llama', p.texto, false, { align: 'center' });
    texto(`al ${t.emergencia}`, p.texto + 2, true, { align: 'center' });
  }
  y += 1;
  separador();

  // 10. Espacio publicitario (centrado, como lo escribió el administrador)
  if (t.publicidad.length > 0) {
    y += caja(x, w, t.publicidad.join('\n'), { negrita: true, align: 'center', pad: p.pad + 4, tam: p.texto + 1 }) + p.hueco;
    separador();
  }

  // 11. Pie
  texto(t.pie, p.texto, false, { align: 'center' });
  return y;
}

/** Renderizador `carta` y renderizador `80mm`: el mismo dibujo con perfil distinto (PDFKit). */
export function renderizar(t: TicketImprimible): Promise<Buffer> {
  const p = t.formato === 'carta' ? CARTA : MM80;
  const crear = (alto: number) =>
    new PDFDocument({
      size: [p.ancho, alto],
      margins: { top: 0, left: 0, right: 0, bottom: 0 },
      compress: false,
      info: { Title: `Ticket ${t.folio ?? ''} · InnovAccess`, Author: t.privada, CreationDate: t.creadoEn, ModDate: t.creadoEn },
    });

  // Primera pasada, en una hoja muy alta, para medir; la segunda ajusta el alto al contenido (el rollo se corta al terminar).
  const medida = crear(20000);
  medida.on('data', () => undefined);
  const final = dibujar(medida, t, p);
  medida.end();
  const alto = Math.max(p.alto ?? 0, Math.ceil(final + p.margen));

  const doc = crear(alto);
  const trozos: Buffer[] = [];
  doc.on('data', (c: Buffer) => trozos.push(c));
  const listo = new Promise<Buffer>((ok) => doc.on('end', () => ok(Buffer.concat(trozos))));
  dibujar(doc, t, p);
  doc.end();
  return listo;
}
