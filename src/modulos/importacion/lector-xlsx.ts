import ExcelJS from 'exceljs';
import WorksheetXform, { FilaCruda } from 'exceljs/lib/xlsx/xform/sheet/worksheet-xform';
import JSZip from 'jszip';
import { Readable } from 'node:stream';
import { ErrorApi } from '../../comun/error-api';

/**
 * Lee un `.xlsx` sin tener el libro completo en memoria. `libro.xlsx.load` crea objetos por fila y por celda para todo el archivo: con
 * ~162 mil filas pasa de 460 MB. Aquí ExcelJS carga todo menos las filas (nombres, estilos, textos, ligas, celdas combinadas) y las
 * filas se leen después, una por una, con las mismas clases de ExcelJS: el valor de cada celda es el mismo que con `load`
 * (`lector-xlsx.spec.ts` compara los dos caminos). El lector por flujo de ExcelJS (`stream.xlsx.WorkbookReader`) no sirve: no aplica
 * ligas ni celdas combinadas y lee distinto las fechas si los estilos vienen después de las hojas, como los escribe Excel.
 */

/** Topes de un archivo: muy por encima del más grande conocido (162 mil filas, 28 MB sin comprimir). */
export const LIMITES = {
  /** Filas con datos entre todas las hojas de la plantilla (o en el CSV). */
  filas: 400_000,
  /** Bytes de todas las partes del `.xlsx` ya descomprimidas. */
  descomprimido: 100 * 1024 * 1024,
  /** Bytes de cada parte que no es una hoja: esas sí quedan enteras en memoria. */
  parte: 10 * 1024 * 1024,
  /** Etiquetas de una hoja que no son de sus filas (ligas, reglas de formato…): también quedan en memoria. */
  etiquetas: 200_000,
  /** Caracteres seguidos sin una etiqueta; Excel no guarda más de 32,767 en una celda. */
  texto: 1024 * 1024,
  /** Partes dentro del `.xlsx`. */
  partes: 2_000,
  /** Celdas dentro de rangos combinados: ExcelJS crea un objeto por cada una. */
  combinadas: 100_000,
};
/** Las de Excel; ni un `.xlsx` ni un CSV pueden traer más. */
export const MAX_COLUMNAS = 16_384;
/** `load` no lee las filas (se leen después) ni las validaciones de datos: crea un objeto por cada celda de su rango y no cambian ningún valor. */
const NO_CARGAR = ['sheetData', 'dataValidations'];
/** Al leer las filas sobra lo que ya leyó `load`. */
const YA_LEIDO = ['dataValidations', 'cols', 'mergeCells', 'hyperlinks', 'conditionalFormatting', 'extLst'];

export const demasiadasFilas = (): ErrorApi =>
  new ErrorApi(400, 'ARCHIVO_INVALIDO', `El archivo trae más de ${LIMITES.filas.toLocaleString('en-US')} filas: divídelo en varios archivos.`);
const demasiadoGrande = (): ErrorApi => new ErrorApi(400, 'ARCHIVO_INVALIDO', 'El archivo de Excel es demasiado grande al descomprimirse: deja solo las hojas de la plantilla o divídelo.');

/** Una hoja: sus filas con algún valor, por número de fila; una celda sin valor es un hueco del arreglo. */
export interface HojaLeida {
  nombre: string;
  filas: string[][];
}

interface HojaModelo {
  /** Ausente si el libro no declara la hoja: `load` la lee, pero no la muestra. */
  id?: number;
  sheetNo: string;
  mergeCells?: string[] | null;
  cols?: unknown;
  hyperlinks?: { address: string; rId?: string }[] | null;
}
interface ModeloLibro {
  worksheets: HojaModelo[];
  worksheetHash: Record<string, HojaModelo>;
  worksheetRels: Record<string, { Id: string; Target: string }[] | undefined>;
  sharedStrings?: object;
  styles?: object;
  properties?: { date1904?: boolean };
  definedNames?: unknown[];
}
/** Una fila de ExcelJS: su `model` acepta lo que sale del XML y `values` lo devuelve ya interpretado. */
type FilaExcel = { model: FilaCruda; readonly hasValues: boolean; readonly values: ExcelJS.CellValue[] };
type ClaseFila = new (hoja: ExcelJS.Worksheet, numero: number) => FilaExcel;

/** Los flujos de JSZip son de una versión vieja, sin iterador asíncrono. */
const flujo = (parte: JSZip.JSZipObject): Readable => new Readable().wrap(parte.nodeStream());

const AJENAS = /<(?!\/|(?:row|c|v|f|is|t|r)[\s/>])/g;

/** Descomprime contando, sin guardar: el tamaño que declara el zip puede ser falso. */
async function revisarTamano(datos: Buffer): Promise<JSZip> {
  const firma = Buffer.from('PK\x01\x02', 'latin1'); // una por parte en el directorio del zip
  let partes = 0;
  for (let i = datos.indexOf(firma); i >= 0; i = datos.indexOf(firma, i + 4)) if (++partes > LIMITES.partes) throw demasiadoGrande();
  const zip = await JSZip.loadAsync(datos);
  let total = 0;
  for (const parte of Object.values(zip.files)) {
    if (parte.dir) continue;
    const esHoja = /xl\/worksheets\/sheet\d+[.]xml/.test(parte.name);
    const esImagen = /xl\/media\//.test(parte.name);
    let propio = 0;
    let ajenas = 0;
    let resto = ''; // desde la última `<`: una etiqueta puede quedar partida entre dos trozos
    for await (const trozo of flujo(parte) as AsyncIterable<Buffer>) {
      propio += trozo.length;
      total += trozo.length;
      if (total > LIMITES.descomprimido || (!esHoja && !esImagen && propio > LIMITES.parte)) throw demasiadoGrande();
      if (!esHoja) continue;
      const xml = resto + trozo.toString('latin1');
      const corte = Math.max(xml.lastIndexOf('<'), 0);
      ajenas += xml.slice(0, corte).match(AJENAS)?.length ?? 0;
      resto = xml.slice(corte);
      if (ajenas > LIMITES.etiquetas || resto.length > LIMITES.texto) throw demasiadoGrande();
    }
  }
  return zip;
}

function celdasDe(rango: string): number {
  const m = /^\$?([A-Z]{1,3})\$?(\d{1,7}):\$?([A-Z]{1,3})\$?(\d{1,7})$/.exec(rango);
  if (!m) return 1;
  const columna = (letras: string) => [...letras].reduce((n, l) => n * 26 + l.charCodeAt(0) - 64, 0);
  return (Math.abs(columna(m[3]) - columna(m[1])) + 1) * (Math.abs(Number(m[4]) - Number(m[2])) + 1);
}

/**
 * El XML de una hoja sin el contenido de `<sheetData>`, para que `load` no analice filas que se leen después. Sin comentarios, CDATA ni
 * DOCTYPE, un `<` solo puede abrir una etiqueta, así que el recorte es exacto; con alguno, o si no hay justo un `<sheetData>`, no se recorta.
 */
function sinFilas(xml: string): string {
  const abre = xml.indexOf('<sheetData>') + '<sheetData>'.length;
  const cierra = xml.indexOf('</sheetData>');
  const claro = abre >= '<sheetData>'.length && cierra >= abre && xml.indexOf('<sheetData', abre) < 0 && xml.indexOf('</sheetData', cierra + 1) < 0 && !xml.includes('<!');
  return claro ? xml.slice(0, abre) + xml.slice(cierra) : xml;
}

/** Las hojas del libro en su orden. Solo guarda las filas de las que `interesa(nombre)`; las demás se leen para validarlas, como `load`. */
export async function leerHojas(datos: Buffer, interesa: (nombre: string) => boolean, texto: (valor: ExcelJS.CellValue) => string): Promise<HojaLeida[]> {
  const zip = await revisarTamano(datos);
  const libro = new ExcelJS.Workbook();

  // `reconcile` borra del modelo lo que hace falta para interpretar las filas: se toma justo antes.
  const xlsx = libro.xlsx as unknown as {
    reconcile(modelo: ModeloLibro, opciones: object): void;
    _processWorksheetEntry(xml: AsyncIterable<string>, ...resto: unknown[]): Promise<void>;
  };
  const procesar = xlsx._processWorksheetEntry.bind(xlsx);
  xlsx._processWorksheetEntry = async (xml, ...resto) => {
    const trozos: string[] = [];
    for await (const t of xml) trozos.push(t);
    await procesar(Readable.from([sinFilas(trozos.join(''))]), ...resto);
  };
  const original = xlsx.reconcile.bind(xlsx);
  let opcionesDeFila: object = {};
  let hojas: { id?: number; ruta: string; ligas: Record<string, string> }[] = [];
  xlsx.reconcile = (modelo, opciones) => {
    const { sharedStrings, styles } = modelo;
    const previas = new Map(Object.entries(modelo.worksheetHash).map(([ruta, h]) => [h, { ruta, ligas: h.hyperlinks ?? [], rels: modelo.worksheetRels[h.sheetNo] ?? [] }]));
    original(modelo, opciones);
    opcionesDeFila = { sharedStrings, styles, date1904: modelo.properties?.date1904, formulae: {} };
    hojas = modelo.worksheets.map((h) => {
      const { ruta, ligas, rels } = previas.get(h) as { ruta: string; ligas: { address: string; rId?: string }[]; rels: { Id: string; Target: string }[] };
      const destino = new Map(rels.map((r) => [r.Id, r.Target]));
      return { id: h.id, ruta, ligas: Object.fromEntries(ligas.filter((l) => l.rId).map((l) => [l.address, destino.get(l.rId as string) as string])) };
    });
    // Un nombre definido (p. ej. el del autofiltro) crea un objeto por celda de su rango y `cols` uno por columna; tampoco cambian valores.
    modelo.definedNames = [];
    for (const h of modelo.worksheets) h.cols = null;
    if (modelo.worksheets.reduce((n, h) => n + (h.mergeCells ?? []).reduce((s, r) => s + celdasDe(r), 0), 0) > LIMITES.combinadas) throw demasiadoGrande();
  };
  await libro.xlsx.load(datos as unknown as ArrayBuffer, { ignoreNodes: NO_CARGAR });

  const auxiliar = new ExcelJS.Workbook().addWorksheet('auxiliar');
  const Fila = auxiliar.getRow(1).constructor as unknown as ClaseFila;
  const unicos = new Map<string, string>(); // TAG y mes se repiten en miles de filas: se guarda una sola copia
  const unico = (t: string): string => {
    const previo = unicos.get(t);
    if (previo === undefined) unicos.set(t, t);
    return previo ?? t;
  };
  let total = 0;
  const leidas = new Map<number, string[][]>();
  for (const { id, ruta, ligas } of hojas) {
    const hoja = id === undefined ? undefined : libro.getWorksheet(id);
    const guardar = hoja !== undefined && interesa(hoja.name);
    const opciones = { ...opcionesDeFila, hyperlinkMap: ligas };
    const filas = new Map<number, string[]>();
    const xform = new WorksheetXform({ maxCols: MAX_COLUMNAS, ignoreNodes: YA_LEIDO });
    const lista = xform.map.sheetData;
    const cerrar = lista.parseClose.bind(lista);
    lista.parseClose = (nombre) => {
      const sigue = cerrar(nombre);
      const cruda = lista.model?.pop();
      if (cruda) {
        cruda.cells = cruda.cells.filter(Boolean);
        lista.childXform.reconcile(cruda, opciones);
        const fila = new Fila(auxiliar, cruda.number);
        fila.model = cruda;
        // Un número de fila repetido reemplaza al anterior, como en `load`.
        if (!guardar) return sigue;
        if (!fila.hasValues) filas.delete(cruda.number);
        else {
          filas.set(cruda.number, fila.values.slice(1).map((v) => unico(texto(v))));
          if (total + filas.size > LIMITES.filas) throw demasiadasFilas();
        }
      }
      return sigue;
    };
    const parte = (zip.file(ruta) ?? zip.file(`/${ruta}`)) as JSZip.JSZipObject;
    await xform.parseStream(flujo(parte).setEncoding('utf8'));
    if (!guardar) continue;

    // Celdas combinadas: `load` las repite con el valor de la primera. Sin filas, la hoja solo trae las que creó la combinación.
    hoja.eachRow((r) => r.eachCell((c) => {
      if (c.type !== ExcelJS.ValueType.Merge) return;
      const maestra = c.master as unknown as { row: number; col: number };
      const fila = filas.get(r.number) ?? [];
      fila[Number(c.col) - 1] = filas.get(Number(maestra.row))?.[Number(maestra.col) - 1] ?? '';
      filas.set(r.number, fila);
    }));
    total += filas.size;
    const numeros = [...filas.keys()].filter((n) => n >= 1);
    if (numeros.some((n, i) => i > 0 && n < numeros[i - 1])) numeros.sort((a, b) => a - b);
    leidas.set(hoja.id, numeros.map((n) => filas.get(n) as string[]));
  }
  return libro.worksheets.filter((w) => leidas.has(w.id)).map((w) => ({ nombre: w.name, filas: leidas.get(w.id) as string[][] }));
}
