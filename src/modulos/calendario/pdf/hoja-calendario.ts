import { diaDeLaSemana, esDomingo, type TipoDia } from '../../../core/calendario';
import { sumarDias, sumarMeses } from '../../../core/meses';
import { GRIS, TINTA } from '../../reportes/pdf/graficas';
import { altoUtil, anchoUtil, CARTA, fuente, LINEA_FILA, MARGEN, nuevoDocumento, recortar } from '../../reportes/pdf/renderizador';
import { MESES_LARGOS } from '../../reportes/pdf/reporte-imprimible';
import type { CalendarioDto } from '../calendario.dto';
import { type Marca, marcasDelAnio } from './marcas';

/**
 * La hoja del calendario de cobro para imprimir (SCRUM-92): carta apaisada, una página, 12 meses de lunes a domingo. Sale de la misma respuesta que la
 * pantalla (`CalendarioDto`). Se entiende en blanco y negro: el vencimiento y el corte van en bloque oscuro, los días para pagar en negrita y la oficina
 * cerrada rayada (el domingo, liso), con una franja abajo si cae dentro del plazo, y el día pospuesto con borde
 * punteado y flecha.
 */
type Doc = PDFKit.PDFDocument;

const AZUL = '#1F365C';
const CAFE = '#8A3B00';
const DURAZNO = '#FFE0C8';
const DOMINGO = '#E8EBF3';
const CERRADO = '#DCE1EA';
const LILA = '#DCD2F2';
const MORADO = '#3D2391';
const COLUMNAS = 4;
const HUECO = 10;
const SEMANA = ['Lu', 'Ma', 'Mi', 'Ju', 'Vi', 'Sá', 'Do'];
const SEMANAS = 6;
const TAM_NOTAS = 8;

function rayado(doc: Doc, x: number, y: number, ancho: number, alto: number): void {
  doc.save();
  doc.rect(x, y, ancho, alto).clip();
  doc.lineWidth(0.8).strokeColor('#A3AEC2');
  for (let d = -alto; d < ancho; d += 4) doc.moveTo(x + d, y + alto).lineTo(x + d + alto, y).stroke();
  doc.restore();
}

function pospuesto(doc: Doc, x: number, y: number, ancho: number, alto: number, color: string): void {
  doc.lineWidth(0.9).dash(2, { space: 1.5 }).rect(x + 1, y + 1, ancho - 2, alto - 2).stroke(color).undash();
  const [fin, medio] = [x + ancho - 3, y + alto / 2];
  doc.lineWidth(0.8).moveTo(fin - 5, medio).lineTo(fin, medio).moveTo(fin - 2, medio - 1.8).lineTo(fin, medio).lineTo(fin - 2, medio + 1.8).stroke(color);
}

type Dia = TipoDia | 'domingo' | null;

/** La celda de un día. */
function celda(doc: Doc, numero: string, x: number, y: number, ancho: number, alto: number, marca: Marca | undefined, dia: Dia): void {
  const cerrado = dia === 'posponer' ? null : dia;
  const lleno = marca === 'corte' ? AZUL : marca === 'vence' && cerrado !== 'inhabil' ? CAFE : cerrado === 'inhabil' ? CERRADO : cerrado === 'domingo' ? DOMINGO : dia === 'posponer' && marca !== 'vence' ? LILA : marca === 'pagar' ? DURAZNO : null;
  if (lleno) doc.rect(x, y, ancho, alto).fill(lleno);
  if (cerrado === 'inhabil') rayado(doc, x, y, ancho, alto);
  if (dia !== null && marca === 'pagar') doc.rect(x, y + alto - 2, ancho, 2).fill(CAFE);
  if (cerrado === 'inhabil' && marca === 'vence') doc.lineWidth(1.8).rect(x + 0.9, y + 0.9, ancho - 1.8, alto - 1.8).stroke(CAFE);
  if (dia === 'posponer') pospuesto(doc, x, y, ancho, alto, marca === 'vence' ? '#FFFFFF' : MORADO);
  const claro = lleno === AZUL || lleno === CAFE;
  fuente(doc, marca !== undefined || dia === 'inhabil' || dia === 'posponer', 8);
  doc.fillColor(claro ? '#FFFFFF' : cerrado === 'inhabil' ? TINTA : cerrado === 'domingo' ? GRIS : dia === 'posponer' ? MORADO : marca === 'pagar' ? CAFE : TINTA);
  // La flecha del pospuesto va a la derecha: el número se corre para no encimarse.
  doc.text(numero, x - (dia === 'posponer' ? 3 : 0) + (ancho - doc.widthOfString(numero)) / 2, y + (alto - doc.currentLineHeight()) / 2 + 0.6, { lineBreak: false });
}

function encabezado(doc: Doc, c: CalendarioDto, privada: string, logo: Buffer | null): void {
  const y = MARGEN.arriba;
  let x: number = MARGEN.izquierda;
  if (logo) {
    // `LogoService` lo guarda siempre en PNG: el ancho y el alto van en los bytes 16 a 23.
    const [w, h] = [logo.readUInt32BE(16), logo.readUInt32BE(20)];
    const escala = Math.min(130 / w, 32 / h);
    doc.image(logo, x, y + (32 - h * escala) / 2, { width: w * escala });
    x += w * escala + 14;
  }
  fuente(doc, true, 20).fillColor(TINTA).text(String(c.anio), x, y + 8, { lineBreak: false });
  x += doc.widthOfString(String(c.anio)) + 14;
  const xLeyenda = CARTA.ancho - MARGEN.derecha - 270;
  const borrador = c.aplicaDesde === null;
  fuente(doc, false, 11).text(recortar(doc, `Calendario de pago · ${privada}`, xLeyenda - x - 12), x, y + (borrador ? 6 : 14), { lineBreak: false });
  if (borrador) fuente(doc, true, 10).fillColor(CAFE).text('BORRADOR, sin activar', x, y + 21, { lineBreak: false });

  const leyenda: [string, Marca | undefined, TipoDia | null, string][] = [
    ['15', 'vence', null, 'Vence la mensualidad'], ['16', 'pagar', null, 'Días para pagar'], ['26', 'corte', null, 'Corte: primer día sin servicio'], ['1', undefined, 'inhabil', 'Oficina cerrada'], ['1', undefined, 'posponer', 'Abre, pero no hay corte'],
  ];
  fuente(doc, false, 7).fillColor(GRIS).text('Vi, Sá y Do nunca hay corte', xLeyenda, y + 31, { lineBreak: false });
  leyenda.forEach(([numero, marca, dia, texto], i) => {
    const lx = xLeyenda + (i < 2 ? 0 : 124);
    const ly = y + (i < 2 ? i : i - 2) * 14;
    celda(doc, numero, lx, ly, 20, 12, marca, dia);
    fuente(doc, false, 8).fillColor(TINTA).text(texto, lx + 25, ly + 2.5, { lineBreak: false });
  });
}

function mes(doc: Doc, periodo: string, x: number, y: number, ancho: number, alto: number, marcas: Map<string, Marca>, dias: ReadonlyMap<string, TipoDia>): void {
  const fila = alto / (SEMANAS + 2);
  const col = ancho / 7;
  const titulo = MESES_LARGOS[Number(periodo.slice(5)) - 1];
  doc.rect(x, y, ancho, fila).fill(AZUL);
  fuente(doc, true, 9).fillColor('#FFFFFF').text(titulo, x + (ancho - doc.widthOfString(titulo)) / 2, y + (fila - doc.currentLineHeight()) / 2 + 0.6, { lineBreak: false });
  fuente(doc, true, 7).fillColor(TINTA);
  SEMANA.forEach((d, i) => doc.text(d, x + i * col + (col - doc.widthOfString(d)) / 2, y + fila + (fila - doc.currentLineHeight()) / 2 + 0.6, { lineBreak: false }));
  let semana = 0;
  for (let dia = `${periodo}-01`; dia.startsWith(periodo); dia = sumarDias(dia, 1)) {
    const i = (diaDeLaSemana(dia) + 6) % 7;
    celda(doc, String(Number(dia.slice(8))), x + i * col, y + (semana + 2) * fila, col, fila, marcas.get(dia), dias.get(dia) ?? (esDomingo(dia) ? 'domingo' : null));
    if (i === 6) semana += 1;
  }
  doc.lineWidth(0.4).strokeColor(LINEA_FILA);
  for (let i = 2; i < SEMANAS + 2; i++) doc.moveTo(x, y + i * fila).lineTo(x + ancho, y + i * fila).stroke();
  doc.lineWidth(0.8).rect(x, y, ancho, alto).stroke(AZUL);
}

/** El PDF del calendario del año. Las notas (a lo más 600 letras en 8 renglones, las valida la API) van abajo y los meses ocupan lo demás: siempre una página. */
export function renderizarCalendario(c: CalendarioDto, privada: string, logo: Buffer | null): Promise<Buffer> {
  const doc = nuevoDocumento(`Calendario de pago ${c.anio} · ${privada}`, CARTA);
  const trozos: Buffer[] = [];
  const listo = new Promise<Buffer>((ok, mal) => {
    doc.on('data', (t: Buffer) => trozos.push(t));
    doc.on('end', () => ok(Buffer.concat(trozos)));
    doc.on('error', mal);
  });
  const ancho = anchoUtil(CARTA);
  encabezado(doc, c, privada, logo);

  const notas = [...(c.dias.length === 0 ? ['Sin días inhábiles capturados.'] : []), ...(c.notas ?? '').split('\n').filter((n) => n !== '')];
  fuente(doc, false, TAM_NOTAS);
  const altos = notas.map((n) => doc.heightOfString(n, { width: ancho - 12 }) + 2);
  const altoNotas = altos.reduce((a, b) => a + b, 0);
  const arriba = MARGEN.arriba + 42;
  const altoMes = Math.min(136, (altoUtil(CARTA) - 42 - altoNotas - HUECO) / 3 - HUECO);
  const anchoMes = (ancho - HUECO * (COLUMNAS - 1)) / COLUMNAS;
  const marcas = marcasDelAnio(c);
  const dias = new Map(c.dias.map((d) => [d.fecha, d.tipo]));
  for (let i = 0; i < 12; i++) {
    mes(doc, sumarMeses(`${c.anio}-01`, i), MARGEN.izquierda + (i % COLUMNAS) * (anchoMes + HUECO), arriba + Math.floor(i / COLUMNAS) * (altoMes + HUECO), anchoMes, altoMes, marcas, dias);
  }
  let y = arriba + 3 * (altoMes + HUECO);
  notas.forEach((n, i) => {
    fuente(doc, false, TAM_NOTAS).fillColor(TINTA).text('•', MARGEN.izquierda + 2, y, { lineBreak: false });
    doc.text(n, MARGEN.izquierda + 12, y, { width: ancho - 12 });
    y += altos[i];
  });
  doc.end();
  return listo;
}
