import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { ErrorApi } from '../../comun/error-api';
import { normalizarTexto } from '../../core/unidad';
import { LIMITES } from './lector-xlsx';
import { construirPlantilla, HOJAS, leerArchivo, PLANTILLA } from './plantilla';

/**
 * Equivalencia del lector por filas con el de antes, que cargaba el libro entero con `libro.xlsx.load`. `referencia` es ese lector tal
 * como estaba: los dos deben dar las mismas filas o el mismo error con cualquier archivo.
 */
jest.setTimeout(60_000); // arma y lee cientos de libros

const encabezado = (x: string): string => normalizarTexto(x).replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');

function texto(valor: ExcelJS.CellValue): string {
  if (valor === null || valor === undefined) return '';
  if (valor instanceof Date) return valor.toISOString().slice(0, 10);
  if (typeof valor === 'object') {
    if ('result' in valor) return texto(valor.result as ExcelJS.CellValue);
    if ('richText' in valor) return valor.richText.map((r) => r.text).join('').trim();
    if ('text' in valor) return String(valor.text).trim();
    return '';
  }
  return String(valor).trim();
}

async function referencia(datos: Buffer): Promise<unknown> {
  const libro = new ExcelJS.Workbook();
  try {
    await libro.xlsx.load(datos as unknown as ArrayBuffer);
  } catch {
    return 'No se pudo leer el archivo de Excel.';
  }
  const filas: unknown[] = [];
  for (const hoja of HOJAS) {
    const ws = libro.worksheets.find((w) => encabezado(w.name) === encabezado(hoja));
    if (!ws) continue;
    const tabla: string[][] = [];
    ws.eachRow({ includeEmpty: false }, (r) => tabla.push((r.values as ExcelJS.CellValue[]).slice(1).map(texto)));
    const ancho = tabla[0]?.length ?? 0;
    if (ancho === 0) continue;
    const [cabecera, ...cuerpo] = tabla.map((x) => Array.from({ length: ancho }, (_, i) => x[i] ?? ''));
    const columnas = cabecera.map(encabezado);
    const faltan = PLANTILLA[hoja].obligatorias.filter((c) => !columnas.includes(c));
    if (faltan.length > 0) return `A la hoja ${hoja} le faltan columnas: ${faltan.join(', ')}.`;
    cuerpo
      .map((celdas, i) => ({ hoja, fila: i + 2, v: { ...Object.fromEntries(PLANTILLA[hoja].columnas.map((c) => [c, ''])), ...Object.fromEntries(columnas.map((c, j) => [c, celdas[j] ?? ''])) } as Record<string, string> }))
      .filter((f) => Object.values(f.v).some((x) => x !== ''))
      // El lector nuevo no devuelve las columnas que no son de la plantilla (nadie las lee).
      .forEach((f) => filas.push({ ...f, v: Object.fromEntries(PLANTILLA[hoja].columnas.map((c) => [c, f.v[c]])) }));
  }
  if (filas.length === 0 && !libro.worksheets.some((w) => HOJAS.some((h) => encabezado(w.name) === encabezado(h)))) return `El archivo no trae ninguna hoja de la plantilla (${HOJAS.join(', ')}).`;
  return filas;
}

const actual = (datos: Buffer, nombre = 'a.xlsx'): Promise<unknown> =>
  leerArchivo(datos, nombre).catch((e: unknown) => {
    if (e instanceof ErrorApi && (e.getResponse() as { codigo: string }).codigo === 'ARCHIVO_INVALIDO') return (e.getResponse() as { mensaje: string }).mensaje;
    throw e;
  });

/** Compara los dos lectores y devuelve el resultado, para revisar además lo esencial de cada caso. */
async function igual(datos: Buffer): Promise<unknown> {
  const esperado = await referencia(datos);
  const obtenido = await actual(datos);
  expect(obtenido).toEqual(esperado);
  return obtenido;
}

type Libro = (libro: ExcelJS.Workbook) => void;
const armar = async (f: Libro): Promise<Buffer> => {
  const libro = new ExcelJS.Workbook();
  f(libro);
  return Buffer.from(await libro.xlsx.writeBuffer());
};
/** Reescribe las partes del zip; `orden` deja primero las hojas y al final estilos y textos, como los guarda Excel. */
async function reempacar(datos: Buffer, cambiar: (nombre: string, xml: string) => string | null = (_, x) => x, comoExcel = true): Promise<Buffer> {
  const zip = await JSZip.loadAsync(datos);
  const peso = (n: string) => (/worksheets\/sheet/.test(n) ? 0 : /styles|sharedStrings/.test(n) ? 2 : 1);
  const nombres = Object.values(zip.files).filter((f) => !f.dir).map((f) => f.name);
  if (comoExcel) nombres.sort((a, b) => peso(a) - peso(b));
  const nuevo = new JSZip();
  for (const n of nombres) {
    const xml = cambiar(n, await zip.files[n].async('string'));
    if (xml !== null) nuevo.file(n, xml);
  }
  return nuevo.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
const hojaXml = (cuerpo: string, cola = '') => `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheetData>${cuerpo}</sheetData>${cola}</worksheet>`;
/** Un libro con una sola hoja `Tags` cuyo XML es el dado. */
const conXml = async (cuerpo: string, cola = '') => reempacar(await armar((l) => void l.addWorksheet('Tags').addRow(['x'])), (n, x) => (n === 'xl/worksheets/sheet1.xml' ? hojaXml(cuerpo, cola) : x));
const CAB = '<row r="1"><c r="A1" t="inlineStr"><is><t>numero</t></is></c><c r="B1" t="inlineStr"><is><t>titular</t></is></c><c r="C1" t="inlineStr"><is><t>placas</t></is></c></row>';

const variado: Libro = (l) => {
  l.addWorksheet('Notas').addRows([['lo que sea', 1], [new Date('2026-01-02')]]);
  const h = l.addWorksheet('HISTORIAL ');
  h.addRows([['Tag', 'Mes', 'Meses pagados'], [80000001, '2025-10', 1], ['80000002', new Date('2025-11-01T00:00:00Z'), 0], ['80000003', new Date('2025-11-30T23:59:00Z'), 1.5]]);
  const t = l.addWorksheet('Tags');
  t.columns = [{ width: 20 }, { width: 10 }, { width: 5, style: { font: { bold: true } } }];
  t.getRow(3).values = ['Número', 'TITULAR', 'placas', '', 'pagado_hasta', 'estatus', 'extra', 'placas'];
  t.getRow(4).values = [10000001, 'R-1', 'vieja', 'sin encabezado', new Date('2026-11-01T00:00:00Z'), ' OK ', 'x', 'ABC'];
  t.getRow(6).values = [{ formula: 'A4+1', result: 10000002 }, { formula: 'B4', result: 'R-2' }, undefined, undefined, { formula: 'E4', result: new Date('2026-12-01T00:00:00Z') }, { formula: '1/0', result: { error: '#DIV/0!' } as never }];
  t.getCell('E6').numFmt = 'dd/mm/yyyy';
  t.getRow(7).values = [{ formula: '0', result: 0 }, true, false, null, 1e21, { error: '#N/A' } as never];
  t.getRow(8).values = [{ richText: [{ text: ' 1000' }, { font: { bold: true }, text: '0003 ' }] }, 'Ñandú & <hijos> "x" 😀', '  ', '', 0.1, 'línea 1\nlínea 2'];
  t.getRow(9).values = [undefined, undefined, undefined, undefined, undefined, undefined, 'solo extra'];
  t.getRow(10).values = [undefined, undefined, 'solo la repetida'];
  t.getCell('A11').font = { bold: true }; // con estilo y sin valor
  t.getRow(400).values = ['10000009', 'R-9'];
  const ti = l.addWorksheet('Titulares');
  ti.addRow(PLANTILLA.Titulares.columnas);
  ti.addRow(['R-1', 'residente', 'Uno', 8710000001, { text: 'uno@demo.mx', hyperlink: 'mailto:uno@demo.mx' }, { text: 5 as never, hyperlink: 'https://demo.mx' }, { text: { richText: [{ text: 'rico' }] } as never, hyperlink: 'https://demo.mx/2' }]);
  ti.getCell('B2').note = 'un comentario';
  ti.autoFilter = 'A1:Q2';
  ti.getCell('B3').dataValidation = { type: 'list', formulae: ['"residente,proveedor"'] };
  l.definedNames.add('Titulares!$A$1:$B$2', 'rango');
  const c = l.addWorksheet('calles');
  c.addRows([['nombre', 'clave_corta'], ['Calle Uno', 'UNO'], ['Calle Dos', 'DOS'], ['Calle Tres', 'TRE']]);
  c.mergeCells('A2:A3');
  c.mergeCells('B4:C7');
  c.addTable({ name: 'T1', ref: 'E1', columns: [{ name: 'z' }], rows: [['1']] });
};

describe('lector de xlsx por filas: mismo resultado que cargar el libro entero', () => {
  it('todos los tipos de celda, huecos, encabezados repetidos, combinadas, ligas y hojas en otro orden', async () => {
    const datos = await armar(variado);
    const filas = (await igual(datos)) as { hoja: string; fila: number; v: Record<string, string> }[];
    expect(await igual(await reempacar(datos))).toEqual(filas); // estilos y textos después de las hojas
    const de = (h: string) => filas.filter((f) => f.hoja === h);
    expect(de('Calles').map((f) => [f.fila, f.v.nombre, f.v.clave_corta])).toEqual([[2, 'Calle Uno', 'UNO'], [3, 'Calle Uno', 'DOS'], [4, 'Calle Tres', 'TRE'], [5, '', 'TRE'], [6, '', 'TRE'], [7, '', 'TRE']]);
    expect(de('Historial').map((f) => Object.values(f.v))).toEqual([['80000001', '2025-10', '1'], ['80000002', '2025-11-01', '0'], ['80000003', '2025-11-30', '1.5']]);
    expect(de('Tags')[0]).toEqual({ hoja: 'Tags', fila: 2, v: { numero: '10000001', titular: 'R-1', placas: 'ABC', pagado_hasta: '2026-11-01', estatus: 'OK', marca_modelo: '' } });
    expect(de('Tags').map((f) => f.fila)).toEqual([2, 3, 4, 5, 6, 8]);
    expect(de('Titulares')[0].v).toMatchObject({ celular: '8710000001', correo: 'uno@demo.mx', calle: '5' });
  });

  it('la plantilla, un libro con fechas de 1904 y uno con fórmulas compartidas', async () => {
    expect(await igual(await construirPlantilla())).toHaveLength(6);
    const con1904 = await armar((l) => {
      l.properties.date1904 = true;
      l.addWorksheet('Tags').addRows([['numero', 'titular', 'pagado_hasta'], ['10000001', 'R-1', new Date('2026-11-01T00:00:00Z')]]);
    });
    expect(await igual(con1904)).toMatchObject([{ v: { pagado_hasta: '2026-11-01' } }]);
    expect(await igual(await conXml(`${CAB}<row r="2"><c r="A2"><f t="shared" ref="A2:A3" si="0">1+1</f><v>2</v></c><c r="B2" t="str"><f>"a"</f><v>a</v></c></row><row r="3"><c r="A3"><f t="shared" si="0"/><v>3</v></c><c r="B3" t="b"><f>1</f><v>1</v></c></row>`))).toHaveLength(2);
  });

  it('XML poco común: filas en desorden o repetidas, celdas sin dirección, textos partidos, celdas vacías', async () => {
    const f = (n: number, a: string) => `<row r="${n}"><c r="A${n}" t="str"><v>${a}</v></c></row>`;
    const casos = [
      CAB + f(5, 'cinco') + f(3, 'tres') + f(3, 'tres bis') + f(9, 'nueve') + '<row r="9"/>',
      f(4, 'cuatro') + CAB,
      `${CAB}<row r="2"><c t="str"><v>sin dirección</v></c></row>`,
      `${CAB}<row r="2"><c r="A2"/><c t="str"><v>le sigue a la A</v></c><c r="C2" s="0"/></row>`,
      `${CAB}<row r="2"><c r="A2" t="inlineStr"><is><r><t>ri</t></r><r><t>co</t></r></is></c><c r="B2" t="str"><v>a&amp;b_x000D_</v></c></row>`,
      `${CAB}<row r="2"><c r="B7"><v>12</v></c><c r="A2"><v>no es número</v></c></row>`,
      `${CAB}<row r="2"></row><row r="3"><c r="A3"><v></v></c></row>`,
      '',
      '<row r="1"/>',
    ];
    for (const c of casos) await igual(await conXml(c));
    // Lo que impide recortar las filas antes de `load`.
    await igual(await conXml(`${CAB}<!-- </sheetData> -->${f(2, 'dos')}`));
    await igual(await conXml(`${CAB}<row r="2"><c r="A2" t="str"><v><![CDATA[</sheetData>]]></v></c></row>`));
    await igual(await conXml(CAB, '<!-- <sheetData> --><hyperlinks><hyperlink ref="A1" r:id="rId1"/></hyperlinks>'));
    await igual(await conXml(CAB, '<mergeCells count="1"><mergeCell ref="A1:B3"/></mergeCells>'));
    // Un texto largo queda partido entre dos trozos del flujo, también a mitad de un carácter de varios bytes.
    const largo = await conXml(CAB + Array.from({ length: 6000 }, (_, i) => f(i + 2, `ñandú 😀 ${i} ${'á'.repeat(i % 37)}`)).join(''));
    expect(await igual(largo)).toHaveLength(6000);
  });

  it('archivos inválidos: el mismo error, también si lo dañado es una hoja que no se importa', async () => {
    const bueno = await armar(variado);
    const invalido = 'No se pudo leer el archivo de Excel.';
    const quitar = (parte: RegExp) => reempacar(bueno, (n, x) => (parte.test(n) ? null : x));
    for (const datos of [
      Buffer.alloc(0), Buffer.from('no soy un excel'), bueno.subarray(0, bueno.length - 200), bueno.subarray(200),
      await conXml(`${CAB}<row r="2"><c r="A2" t="s"><v>999</v></c></row>`),
      await conXml(`${CAB}<row><c r="A2"><v>1</v></c></row>`),
      await conXml(`${CAB}<row r="2"><c r="A2"><v>1</c></row>`),
      await conXml(`${CAB}<row r="2"><c r="ZZZ2"><v>1</v></c></row>`),
      await conXml(CAB, '<mergeCells count="2"><mergeCell ref="A1:B2"/><mergeCell ref="B2:C3"/></mergeCells>'),
      await reempacar(bueno, (n, x) => (n === 'xl/worksheets/sheet1.xml' ? x.slice(0, 300) + '<' + x.slice(300) : x)),
      await quitar(/sheet\d\.xml\.rels$/),
    ]) expect(await igual(datos)).toBe(invalido);
    for (const parte of [/sharedStrings/, /styles/, /workbook\.xml$/, /workbook\.xml\.rels/, /worksheets\/sheet3/, /theme/]) await igual(await quitar(parte));
    // Una fecha imposible antes daba 500: ahora, el error del archivo.
    const fecha = await armar((l) => {
      l.addWorksheet('Tags').addRows([['numero', 'titular', 'pagado_hasta'], ['10000001', 'R-1', 1e12]]);
      l.getWorksheet('Tags')!.getCell('C2').numFmt = 'yyyy-mm-dd';
    });
    await expect(referencia(fecha)).rejects.toThrow(RangeError);
    expect(await actual(fecha)).toBe('La fila 2 de la hoja Tags trae una celda que no se puede leer: revisa sus fechas.');
    expect(await igual(await armar((l) => void l.addWorksheet('Otra').addRow(['a'])))).toMatch(/ninguna hoja de la plantilla/);
    expect(await igual(await armar((l) => void l.addWorksheet('Tags')))).toEqual([]);
    expect(await igual(await armar((l) => void l.addWorksheet('Tags').addRows([['numero'], ['1']])))).toBe('A la hoja Tags le faltan columnas: titular.');
  });

  it('100 libros al azar', async () => {
    // LCG con `imul`: el producto exacto de 32 bits; se usan los bits altos, que son los que varían bien.
    let x = 20261222;
    let comparadas = 0;
    const azar = (n: number) => Math.floor(((x = (Math.imul(x, 1103515245) + 12345) >>> 0) / 2 ** 32) * n);
    const valores: (() => ExcelJS.CellValue)[] = [
      () => null, () => '', () => ' ', () => azar(1e8), () => azar(1000) / 7, () => -azar(50), () => `t${azar(99)}`, () => String(80000000 + azar(5)),
      () => new Date(Date.UTC(2020 + azar(9), azar(12), 1 + azar(28), azar(24))), () => azar(2) === 0, () => ({ formula: 'A1', result: azar(3) }),
      () => ({ formula: 'A1', result: `r${azar(9)}` }), () => ({ formula: 'A1' }) as ExcelJS.CellValue, () => ({ richText: [{ text: `a${azar(9)}` }, { text: ' b ' }] }),
      () => ({ text: `l${azar(9)}`, hyperlink: 'https://demo.mx' }), () => ({ error: '#REF!' }) as ExcelJS.CellValue,
    ];
    for (let k = 0; k < 100; k++) {
      const datos = await armar((l) => {
        for (const hoja of [...HOJAS, 'Extra' as const].filter(() => azar(3) > 0).sort(() => azar(3) - 1)) {
          const ws = l.addWorksheet(hoja);
          const inicio = 1 + azar(3);
          const columnas = hoja === 'Extra' ? ['a', 'b'] : [...PLANTILLA[hoja].columnas, ...(azar(3) ? [] : ['otra', PLANTILLA[hoja].columnas[0]])];
          ws.getRow(inicio).values = columnas;
          for (let i = 0; i < azar(12); i++) for (let j = 1; j <= columnas.length + 1; j++) if (azar(3)) ws.getCell(inicio + 1 + azar(15), j).value = valores[azar(valores.length)]();
          if (azar(4) === 0) ws.mergeCells(inicio + 1 + azar(4), 1 + azar(2), inicio + 6 + azar(4), 3 + azar(2));
        }
        if (l.worksheets.length === 0) l.addWorksheet('Vacia');
      });
      const filas = await igual(k % 2 ? datos : await reempacar(datos));
      if (Array.isArray(filas)) comparadas += filas.length;
    }
    expect(comparadas).toBeGreaterThan(500); // que el azar no se quede en libros vacíos o con error
  });
});

describe('csv: sin cambios', () => {
  it('separadores, comillas, saltos, BOM, columnas de más y encabezados repetidos', async () => {
    const leer = (t: string) => actual(Buffer.from(t, 'utf8'), 'a.csv');
    expect(await leer('﻿numero;titular;otra\r\n1;"a;""b""";x\r\n\r\n;;solo otra\n2;R')).toEqual([
      { hoja: 'Tags', fila: 2, v: { numero: '1', titular: 'a;"b"', placas: '', pagado_hasta: '', estatus: '', marca_modelo: '' } },
      { hoja: 'Tags', fila: 3, v: { numero: '', titular: '', placas: '', pagado_hasta: '', estatus: '', marca_modelo: '' } },
      { hoja: 'Tags', fila: 4, v: { numero: '2', titular: 'R', placas: '', pagado_hasta: '', estatus: '', marca_modelo: '' } },
    ]);
    expect(await leer('nombre,clave_corta,nombre\nvieja,U,nueva\nvieja,,\n"Calle\nDos",D')).toEqual([
      { hoja: 'Calles', fila: 2, v: { nombre: 'nueva', clave_corta: 'U', colonia: '' } },
      { hoja: 'Calles', fila: 4, v: { nombre: '', clave_corta: 'D', colonia: '' } },
    ]);
    expect(await leer('')).toBe('El archivo está vacío.');
    expect(await leer('a,b\n1,2')).toBe('No se reconoce el tipo de datos del CSV por sus encabezados.');
  });
});

describe('archivos hostiles: error claro antes de llenar la memoria', () => {
  const GRANDE = /demasiado grande al descomprimirse/;
  const originales = { ...LIMITES };
  afterEach(() => void Object.assign(LIMITES, originales));

  it('muy comprimido: una hoja o una parte enorme se rechaza por lo que mide de verdad', async () => {
    const espacios = ' '.repeat(1024 * 1024);
    const bomba = async (n: string, mb: number) => {
      const zip = await JSZip.loadAsync(await armar((l) => void l.addWorksheet('Tags').addRow(['numero', 'titular'])));
      zip.file(n, espacios.repeat(mb));
      return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    };
    Object.assign(LIMITES, { descomprimido: 4 * 1024 * 1024, cargado: 1024 * 1024 });
    const hoja = await bomba('xl/worksheets/sheet1.xml', 5);
    expect(hoja.length).toBeLessThan(100 * 1024);
    expect(await actual(hoja)).toMatch(GRANDE);
    expect(await actual(await bomba('xl/sharedStrings.xml', 2))).toMatch(GRANDE);
  });

  it('demasiadas filas (xlsx y csv), partes o celdas combinadas', async () => {
    LIMITES.filas = 3;
    const filas = (n: number) => Array.from({ length: n }, (_, i) => [String(10000000 + i), 'R-1']);
    const xlsx = (n: number) => armar((l) => void l.addWorksheet('Tags').addRows([['numero', 'titular'], ...filas(n)]));
    const csv = (n: number) => Buffer.from([['numero', 'titular'], ...filas(n)].map((f) => f.join(',')).join('\n') + '\n');
    expect(await actual(await xlsx(2))).toHaveLength(2);
    expect(await actual(await xlsx(3))).toMatch(/más de 3 filas/);
    expect(await actual(csv(2), 'a.csv')).toHaveLength(2);
    expect(await actual(csv(3), 'a.csv')).toMatch(/más de 3 filas/);
    expect(await actual(await conXml(CAB, '<mergeCells count="1"><mergeCell ref="A2:XFD1048576"/></mergeCells>'))).toMatch(GRANDE);
    expect(await actual(Buffer.from(`numero,titular\n${','.repeat(20_000)}`), 'a.csv')).toMatch(/demasiadas columnas/);
    LIMITES.etiquetas = 1000; // son de todo el libro: las de estilos, relaciones y demás partes también cuentan
    const ligas = (n: number) => conXml(`${CAB}${'<row r="2"/>'.repeat(200)}`, `<hyperlinks>${'<hyperlink ref="A9"/>'.repeat(n)}</hyperlinks>`);
    expect(await igual(await ligas(20))).toEqual([]);
    expect(await actual(await ligas(1000))).toMatch(GRANDE);
    LIMITES.textoFila = 100_000;
    expect(await actual(await conXml(`${CAB}<row r="2"><c r="A2" t="str"><v>${'x'.repeat(300_000)}</v></c></row>`))).toMatch(GRANDE);
    Object.assign(LIMITES, originales, { filasCatalogo: 2 });
    expect(await actual(csv(2), 'a.csv')).toHaveLength(2);
    expect(await actual(csv(3), 'a.csv')).toMatch(/más de 2 filas entre Calles/);
    expect(await actual(Buffer.from(`tag,mes,meses_pagados\n${'1,2025-01,1\n'.repeat(3)}`), 'a.csv')).toHaveLength(3);
    LIMITES.celdas = 100;
    expect(await actual(await conXml(`${CAB}<row r="2"><c r="CZ2"><v>1</v></c></row>`))).toMatch(/demasiadas celdas/);
    expect(await actual(Buffer.from(`numero,titular\n1,a${','.repeat(100)}\n`), 'a.csv')).toMatch(/demasiadas celdas/);
    LIMITES.partes = 3;
    expect(await actual(await xlsx(1))).toMatch(GRANDE);
  });

  it('una validación o un autofiltro sobre columnas enteras ya no crea un objeto por celda', async () => {
    const datos = await reempacar(await armar((l) => void l.addWorksheet('Tags').addRows([['numero', 'titular'], ['10000001', 'R-1']])), (n, x) =>
      n === 'xl/worksheets/sheet1.xml' ? x.replace('</sheetData>', '</sheetData><dataValidations count="1"><dataValidation type="list" sqref="A1:Z1048576"><formula1>"a,b"</formula1></dataValidation></dataValidations>')
        : n === 'xl/workbook.xml' ? x.replace('</sheets>', '</sheets><definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="0">Tags!$A$1:$Z$1048576</definedName></definedNames>') : x);
    expect(await actual(datos)).toHaveLength(1);
  });
});
