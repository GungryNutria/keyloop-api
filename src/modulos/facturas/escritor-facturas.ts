import ExcelJS from 'exceljs';
import { REGIMENES, USOS } from '../../core/datos-fiscales';
import type { EstadoFacturaDto, FacturaDto } from './facturas.dto';

export const TIPO_XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const ESTADO: Record<EstadoFacturaDto, string> = { pendiente: 'Pendiente', hecha: 'Hecha', rechazada: 'Rechazada', cancelada: 'Cancelada', por_cancelar: 'Por cancelar' };
const METODO: Record<string, string> = { efectivo: 'Efectivo', tarjeta: 'Tarjeta', transferencia: 'Transferencia', en_linea: 'En línea' };
const COLUMNAS: [string, number][] = [
  ['Estado', 13], ['Ticket', 9], ['Fecha', 17], ['Persona', 28], ['RFC', 16], ['Nombre o razón social', 32], ['Régimen fiscal', 34], ['Código postal', 13], ['Uso de CFDI', 30], ['Correo', 30], ['Forma de pago', 15],
  ['Subtotal', 12], ['IVA', 12], ['Total', 12], ['Folio fiscal', 39], ['Motivo', 30], ['Datos actualizados el', 20],
];
const conNombre = (clave: string, lista: readonly { clave: string; nombre: string }[]): string => [clave, lista.find((x) => x.clave === clave)?.nombre].filter(Boolean).join(' ');
const fechaHora = (iso: string, zona: string): string => new Date(iso).toLocaleString('sv-SE', { timeZone: zona, dateStyle: 'short', timeStyle: 'short' });

/** Una fila por factura. Los textos van como texto (nunca fórmulas) y los importes como números en pesos. */
export async function escribirFacturas(filas: readonly FacturaDto[], zona: string): Promise<Buffer> {
  const libro = new ExcelJS.Workbook();
  libro.creator = 'keyloop';
  const hoja = libro.addWorksheet('Facturas', { views: [{ state: 'frozen', ySplit: 1 }] });
  hoja.columns = COLUMNAS.map(([header, width]) => ({ header, width }));
  hoja.getRow(1).font = { bold: true };
  for (const f of filas) {
    const d = f.datosFiscales;
    const fila = hoja.addRow([
      ESTADO[f.estado], f.ticket.folio, fechaHora(f.solicitadaEn, zona), f.titular.nombre,
      ...(d ? [d.rfc, d.razonSocial, conNombre(d.regimenFiscal, REGIMENES), d.codigoPostal, conNombre(d.usoCfdi, USOS), d.correo] : [f.estado === 'pendiente' ? 'Faltan datos' : null, null, null, null, null, null]),
      METODO[f.ticket.metodo] ?? f.ticket.metodo, f.subtotalCentavos / 100, f.ivaCentavos / 100, f.totalCentavos / 100, f.folioFiscal, f.motivo, d?.actualizadoEn ? fechaHora(d.actualizadoEn, zona) : null,
    ]);
    for (const c of [12, 13, 14]) fila.getCell(c).numFmt = '#,##0.00';
  }
  return Buffer.from(await libro.xlsx.writeBuffer());
}
