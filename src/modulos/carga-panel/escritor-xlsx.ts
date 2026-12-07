import ExcelJS from 'exceljs';
import { ENCABEZADOS_CARGA, FilaCarga } from '../../core/carga-panel';

/** Hoja de la carga vigente. */
export const HOJA_CARGA = 'CARGA PANEL VIGENTE';
export const TIPO_ARCHIVO_CARGA = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export const EXTENSION_CARGA = 'xlsx';

/**
 * Único lugar que conoce el formato del archivo: si la muestra de E-6 pide csv o texto plano, solo cambia este
 * escritor (las filas las arma `core/carga-panel`). Una hoja, encabezados en la fila 1, texto salvo `*Gender` y `Room No.`.
 */
export async function escribirCarga(filas: readonly FilaCarga[]): Promise<Buffer> {
  const libro = new ExcelJS.Workbook();
  libro.creator = 'InnovAccess';
  libro.created = new Date(0);
  libro.modified = new Date(0);
  const hoja = libro.addWorksheet(HOJA_CARGA);
  hoja.addRow([...ENCABEZADOS_CARGA]);
  for (const f of filas) {
    const fila = hoja.addRow(ENCABEZADOS_CARGA.map((c) => f[c]));
    ENCABEZADOS_CARGA.forEach((c, i) => {
      if (c !== '*Gender' && c !== 'Room No.') fila.getCell(i + 1).numFmt = '@';
    });
  }
  return Buffer.from(await libro.xlsx.writeBuffer());
}
