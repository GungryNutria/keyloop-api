import ExcelJS from 'exceljs';
import { convertir } from '../scripts/convertir-inovaccess';
import { escenarioHttp } from './arnes';

/** Lo que el convertidor saca del Excel de INOVACCESS debe pasar la validación de la importación (vista previa de producción, 2026-11-28). */
async function excelFicticio(): Promise<Buffer> {
  const l = new ExcelJS.Workbook();
  const r = l.addWorksheet('RESIDENTES');
  r.addRow(['NOMBRE', 'TELEFONO', 'CALLE', 'DEPTO CASA', 'TAG', 'ESTATUS', '2026-11']);
  r.addRow(['Ana Convertida Demo', '8710000501', 'Calle Uno', '501', '65000001', 'CORRECTO', 1]);
  r.addRow(['Beto Sin Depto Demo', '8710000502', 'Calle Uno', '', '65000002', 'OK', 1]); // residente sin interior: sigue siendo error
  const p = l.addWorksheet('proveedores');
  p.addRow(['NOMBRE', 'TELEFONO', 'CALLE FRACCIONAMIENTO', 'DEPTO CASA', 'TAG', 'ESTATUS', '2026-11']);
  p.addRow(['Proveedor Demo', '8710000503', 'Calle Uno', '', '65000003', 'NO RECIBIR PAGO | nota demo', 1]); // calle sin interior y estatus que es una nota
  const e = l.addWorksheet('ESCOLAR 2026');
  e.addRow(['NOMBRE', 'TELEFONO', 'CALLE', 'DEPTO CASA', 'TAG', 'STATUS', 'PUESTO']);
  e.addRow(['Escolar Demo', '8710000504', 'Calle Uno', '', '65000004', 'CORRECTO', 'Docente o personal escolar']);
  e.addRow(['Escolar Sin Calle Demo', '8710000505', '', '', '65000005', 'OK', 'padre de familia']);
  return Buffer.from(await l.xlsx.writeBuffer());
}

describe('importación de lo que genera el convertidor (REQ-52, REQ-112, REQ-127)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo']);
  });
  afterAll(() => e.cerrar());

  it('solo el residente exige su domicilio; estatus CORRECTO, nota y puesto docente ya no son errores', async () => {
    const { plantilla } = await convertir(await excelFicticio(), { ultimoMes: '2026-11', cicloFin: '2027-07' });
    const r = await e.api('admin.demo').enviarArchivo('/api/v1/importaciones', plantilla, 'plantilla.xlsx');
    expect(r.status).toBe(201);
    // El único error es el residente sin depto y, en cascada, su TAG; el resto de las filas pasa.
    expect(r.body.errores).toEqual([
      { hoja: 'Titulares', fila: 3, columna: 'interior', motivo: 'El depto o casa es obligatorio.' },
      { hoja: 'Tags', fila: 3, columna: 'titular', motivo: 'El titular no está en el archivo ni en el sistema.' },
    ]);
    expect(r.body.titularesNuevos).toBe(4);
    expect(r.body.advertencias.filter((a: { columna: string }) => a.columna === 'calle' || a.columna === 'interior')).toHaveLength(2);
  });
});
