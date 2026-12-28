import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { libroCompleto } from '../perf/memoria-importacion';

/**
 * Lee cada archivo en un proceso con el heap limitado a 192 MB. El límite lo pone V8, así que no depende de la carga del runner; además
 * se revisa el RSS, donde cuentan los buffers, con la generación joven también limitada (en un equipo con mucha memoria V8 la deja crecer
 * y el RSS varía de una corrida a otra). El flujo completo en un contenedor de 384 MB lo revisa `.github/workflows/memoria.yml`.
 */
describe('memoria al leer una importación', () => {
  const MB = 1024 * 1024;
  const carpeta = mkdtempSync(join(tmpdir(), 'keyloop-memoria-'));
  afterAll(() => rmSync(carpeta, { recursive: true, force: true }));

  async function leer(datos: Buffer, nombre = 'libro.xlsx'): Promise<{ salida: string; rss: number }> {
    const ruta = join(carpeta, nombre);
    writeFileSync(ruta, datos);
    // `maxRSS` hereda en Linux el pico de quien lanza el proceso (un trabajador de Jest que ya pesaba más que el límite): `VmHWM` es solo del hijo.
    const programa = `const pico = () => { try { return Number(/VmHWM:\\s+(\\d+)/.exec(require('node:fs').readFileSync('/proc/self/status', 'utf8'))[1]); } catch { return process.resourceUsage().maxRSS; } };
      require(process.argv[1]).leerArchivo(require('node:fs').readFileSync(process.argv[2]), process.argv[2])
      .then((f) => f.length + ' filas', (e) => e.getResponse().mensaje)
      .then((salida) => console.log(JSON.stringify({ salida, rss: Math.round(pico() / 1024) })))`;
    const { stdout } = await promisify(execFile)(process.execPath, ['--max-old-space-size=192', '--max-semi-space-size=8', '-e', programa, resolve('dist/modulos/importacion/plantilla.js'), ruta]);
    return JSON.parse(stdout) as { salida: string; rss: number };
  }

  it('lee ~162 mil filas con 192 MB de heap (el lector que cargaba el libro entero muere todavía con 256)', async () => {
    const { archivo, celdas, tags } = await libroCompleto();
    expect((await leer(archivo)).salida).toBe(`${22 + 3491 + 7167 + tags + celdas} filas`);
  }, 180_000);

  it('lee un xlsx y un csv de historial junto al tope de filas', async () => {
    const celdas = Array.from({ length: 249_000 }, (_, i) => [80_000_000 + (i >> 5), `${2022 + ((i >> 2) & 3)}-0${1 + (i & 7)}`, 1]);
    const csv = await leer(Buffer.from(`tag,mes,meses_pagados\n${celdas.map((c) => c.join(',')).join('\n')}`), 'libro.csv');
    expect(csv.salida).toBe('249000 filas');
    expect(csv.rss).toBeLessThan(330);
    const { archivo, celdas: n, tags } = await libroCompleto(1.76, 1.51);
    const xlsx = await leer(archivo);
    expect(Number(xlsx.salida.split(' ')[0])).toBeGreaterThan(n + tags);
    expect(xlsx.rss).toBeLessThan(330);
    if (process.env.VER_MEMORIA) process.stderr.write(`csv ${csv.rss} MB · xlsx ${xlsx.rss} MB · ${xlsx.salida}\n`);
  }, 180_000);

  const repetir = (t: string, mb: number) => t.repeat(Math.floor((mb * MB) / Buffer.byteLength(t)));
  const CAB = '<row r="1"><c r="A1" t="str"><v>numero</v></c><c r="B1" t="str"><v>titular</v></c></row>';
  const hoja = (filas: string, cola = '') => ({ 'xl/worksheets/sheet1.xml': `<worksheet xmlns="x"><sheetData>${CAB}${filas}</sheetData>${cola}</worksheet>` });
  const nueve = (nombre: (i: number) => string, xml: string) => Object.fromEntries(Array.from({ length: 9 }, (_, i) => [nombre(i + 1), xml]));
  const filas = (n: number, f: (i: number) => string) => Array.from({ length: n }, (_, i) => `<row r="${i + 2}">${f(i + 2)}</row>`).join('');
  const GRANDE = /demasiado grande al descomprimirse/;
  const CELDAS = /demasiadas celdas/;

  // Muy comprimidos: todos pesan menos de 2 MB. Los primeros salieron de la revisión del PR 119.
  it.each<[string, () => Record<string, string | Buffer>, RegExp]>([
    ['2,000 filas con un valor en la columna XFD', () => hoja(filas(2000, (i) => `<c r="XFD${i}"><v>1</v></c>`)), CELDAS],
    ['estilos', () => ({ 'xl/styles.xml': `<styleSheet><cellXfs>${repetir('<xf/>', 9.5)}</cellXfs></styleSheet>` }), GRANDE],
    ['9 partes de comentarios', () => nueve((i) => `xl/comments${i}.xml`, `<comments><commentList>${repetir('<comment ref="A1"/>', 9.5)}</commentList></comments>`), GRANDE],
    ['9 partes de relaciones', () => nueve((i) => `xl/worksheets/_rels/sheet${i}.xml.rels`, `<Relationships>${repetir('<Relationship Id="a"/>', 9.5)}</Relationships>`), GRANDE],
    ['hoja de 78 MB con un emoji', () => hoja(`<row r="2"><c r="A2" t="str"><v>\u{1F600}</v></c></row>${repetir('<row r="3"></row>', 78)}`), /^1 filas$/],
    ['hoja de 95 MB con un emoji', () => hoja(`<row r="2"><c r="A2" t="str"><v>\u{1F600}</v></c></row>${repetir('<row r="3"></row>', 95)}`), GRANDE],
    ['hoja de 78 MB con un comentario XML', () => hoja(`<!-- x -->${repetir('<row r="2"></row>', 78)}`), /^0 filas$/],
    ['un comentario XML de 78 MB', () => hoja('', `<!--😀${repetir('x', 78)}-->`), GRANDE],
    ['imagen de 95 MB', () => ({ 'xl/media/image1.png': Buffer.alloc(95 * MB) }), /^1 filas$/],
    ['textos con formato vacíos', () => ({ 'xl/sharedStrings.xml': `<sst>${repetir('<si><r/></si>', 19)}</sst>` }), GRANDE],
    ['una celda de 78 MB', () => hoja(`<row r="2"><c r="A2" t="str"><v>${repetir('😀', 78)}</v></c></row>`), GRANDE],
    ['una celda de 78 MB partida en etiquetas', () => hoja(`<row r="2"><c r="A2" t="str"><v>${repetir(`${'ñ'.repeat(1000)}<z/>`, 78)}</v></c></row>`), /^0 filas$/],
    ['75 MB de textos distintos', () => hoja(filas(1500, (i) => `<c r="A${i}" t="str"><v>${i}${'ñ'.repeat(25_000)}</v></c>`)), GRANDE],
    ['combinadas altas en columnas lejanas', () => hoja('', `<mergeCells><mergeCell ref="ALL2:ALL90000"/></mergeCells>`), GRANDE],
    ['etiquetas vacías en una celda', () => hoja(`<row r="2"><c r="A2" t="inlineStr"><is>${repetir('<r/>', 15)}</is></c></row>`), GRANDE],
    ['millones de atributos en una fila', () => hoja(`<row r="2"${Array.from({ length: 5e6 }, (_, i) => ` a${i.toString(36)}=""`).join('')}></row>`), GRANDE],
    ['millones de atributos en los estilos', () => ({ 'xl/styles.xml': `<styleSheet${Array.from({ length: 1.5e6 }, (_, i) => ` a${i.toString(36)}=""`).join('')}></styleSheet>` }), GRANDE],
    ['un atributo de 76 MB', () => hoja(`<row r="2" x="😀${repetir('a', 76)}"></row>`), GRANDE],
    ['un CDATA de 76 MB', () => hoja(`<row r="2"><c r="A2" t="str"><v><![CDATA[😀${repetir('a', 76)}]]></v></c></row>`), GRANDE],
    ['combinada con el nombre de la hoja', () => hoja('', '<mergeCells><mergeCell ref="Tags!A2:XFD1048576"/></mergeCells>'), /^No se pudo leer/],
    ['combinada con ceros a la izquierda', () => hoja('', '<mergeCells><mergeCell ref="A2:XFD001048576"/></mergeCells>'), /^No se pudo leer/],
    ['un formato de número enorme', () => ({
      'xl/styles.xml': `<styleSheet><numFmts><numFmt numFmtId="200" formatCode="${'x'.repeat(200_000)}"/></numFmts><cellXfs><xf/><xf numFmtId="200"/></cellXfs></styleSheet>`,
      ...hoja(filas(3000, (i) => `<c r="A${i}" s="1"><v>1</v></c>`)),
    }), GRANDE],
    ['240 mil filas de Tags', () => hoja(filas(240_000, (i) => `<c r="A${i}"><v>${10_000_000 + i}</v></c><c r="B${i}" t="str"><v>R-${i}</v></c>`)), /más de 30,000 filas entre Calles/],
  ])('no la agota: %s', async (_, partes, esperado) => {
    const libro = new ExcelJS.Workbook();
    libro.addWorksheet('Tags').addRows([['numero', 'titular'], ['10000001', 'R-1']]);
    const zip = await JSZip.loadAsync(await libro.xlsx.writeBuffer());
    for (const [nombre, contenido] of Object.entries(partes())) zip.file(nombre, contenido);
    const { salida, rss } = await leer(await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 1 } }));
    if (process.env.VER_MEMORIA) process.stderr.write(`${rss} MB · ${_} · ${salida}\n`);
    expect(salida).toMatch(esperado);
    expect(rss).toBeLessThan(330);
  }, 180_000);
});
