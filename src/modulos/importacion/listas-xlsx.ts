import ExcelJS from 'exceljs';
import type { NoCoincide } from './importacion.service';

export const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export interface FilaCatalogo { colonia: string | null; calle: string; edificio: string | null; departamento: string; domicilio_id: string; colonia_id: string | null; calle_id: string; edificio_id: string | null }

/** Todo va como texto: un nombre que empieza con `=` no es una fórmula, y «001» no pierde sus ceros al editarlo. */
function hoja(libro: ExcelJS.Workbook, nombre: string, columnas: [string, number][], filas: Iterable<(string | null)[]>): void {
  const ws = libro.addWorksheet(nombre, { views: [{ state: 'frozen', ySplit: 1 }] });
  ws.columns = columnas.map(([header, width]) => ({ header, width, style: { numFmt: '@' } }));
  ws.getRow(1).font = { bold: true };
  for (const f of filas) ws.addRow(f);
}
const escribir = async (libro: ExcelJS.Workbook): Promise<Buffer> => Buffer.from(await libro.xlsx.writeBuffer());

/** Los domicilios activos con sus ids, para poner `domicilio_id` en el archivo de residentes (spec 058, E2). Sin residentes. */
export function escribirCatalogo(filas: readonly FilaCatalogo[], privada: string, fecha: string): Promise<Buffer> {
  const libro = new ExcelJS.Workbook();
  const columnas: [keyof FilaCatalogo, number][] = [['colonia', 24], ['calle', 28], ['edificio', 24], ['departamento', 14], ['domicilio_id', 38], ['colonia_id', 38], ['calle_id', 38], ['edificio_id', 38]];
  hoja(libro, 'Lista', columnas, filas.map((f) => columnas.map(([c]) => f[c])));
  hoja(libro, 'Datos', [['dato', 16], ['valor', 40]], [['privada', privada], ['fecha', fecha], ['domicilios', String(filas.length)]]);
  return escribir(libro);
}

export function escribirNoCoinciden(filas: readonly NoCoincide[]): Promise<Buffer> {
  const libro = new ExcelJS.Workbook();
  hoja(libro, 'No coinciden', [['fila', 8], ['clave', 16], ['nombre', 32], ['domicilio', 44], ['domicilio_id', 38], ['motivo', 50], ['tags_fuera', 30]],
    filas.map((f) => [String(f.fila), f.clave, f.nombre, f.domicilio, f.domicilioId, f.motivo, f.tags.join(', ')]));
  return escribir(libro);
}
