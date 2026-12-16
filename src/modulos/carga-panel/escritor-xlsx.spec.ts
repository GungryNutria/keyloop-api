import ExcelJS from 'exceljs';
import { armarCarga, ENCABEZADOS_CARGA, TagDeCarga } from '../../core/carga-panel';
import { escribirCarga, HOJA_CARGA } from './escritor-xlsx';

describe('escritor de la carga al panel (spec 017, S-5: plantilla del panel Hikvision)', () => {
  const tags: TagDeCarga[] = [
    { titularId: 'a', tipo: 'residente', numero: '10000001' },
    { titularId: 'a', tipo: 'residente', numero: '10000002' },
  ];

  it('una hoja `sheet1` con las 11 columnas, Floor No. vacía y los tipos de celda de la plantilla', async () => {
    const { filas } = armarCarga(tags, 'DEMO', [{ titularId: 'a', bloque: 0, personId: 45837 }]);
    const libro = new ExcelJS.Workbook();
    await libro.xlsx.load((await escribirCarga(filas)) as unknown as ArrayBuffer);

    expect(HOJA_CARGA).toBe('sheet1');
    expect(libro.worksheets.map((h) => h.name)).toEqual(['sheet1']);
    const hoja = libro.worksheets[0];
    expect((hoja.getRow(1).values as unknown[]).slice(1)).toEqual([...ENCABEZADOS_CARGA]);
    expect(hoja.getRow(1).cellCount).toBe(11);
    expect(hoja.getCell('K1').value).toBe('Floor No.');

    const valores = (hoja.getRow(2).values as unknown[]).slice(1);
    expect(valores.slice(0, 4)).toEqual(['0045837', 'DEMO/Residente', 'Residente 45837', 1]);
    expect(valores.slice(8, 10)).toEqual(['10000001;10000002', 1]);
    for (const c of ['E2', 'F2', 'G2', 'H2', 'K2']) expect([null, undefined, '']).toContain(hoja.getCell(c).value);

    const T = ExcelJS.ValueType;
    expect(['A2', 'B2', 'C2', 'I2'].map((c) => hoja.getCell(c).type)).toEqual([T.String, T.String, T.String, T.String]);
    expect(['D2', 'J2'].map((c) => hoja.getCell(c).type)).toEqual([T.Number, T.Number]);
    expect(hoja.getCell('A2').numFmt).toBe('@');
    expect(hoja.rowCount).toBe(2);
  });
});
