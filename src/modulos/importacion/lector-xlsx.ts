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

/**
 * Topes de un archivo. El más grande conocido trae 162 mil filas (17 mil sin Historial), 28 MB sin comprimir y 555 mil celdas, y su
 * historial crece ~76 mil filas por año. `memoria.yml` importa un libro cerca de los dos topes de filas con 384 MB. Son límites
 * razonables para lo que sube un administrador, no una defensa contra cualquier archivo armado a propósito.
 */
export const LIMITES = {
  /** Filas con datos entre todas las hojas de la plantilla (o en el CSV). */
  filas: 250_000,
  /** De esas, las de Calles, Domicilios, Titulares, Vehiculos y Tags: el análisis guarda mucho más por cada una que por una de Historial. */
  filasCatalogo: 30_000,
  /** Suma del ancho de las filas, hasta su última celda con valor. */
  celdas: 2_000_000,
  /** Caracteres de todas las celdas, y los de una sola fila. */
  texto: 20_000_000,
  textoFila: 1_000_000,
  /** Etiquetas de una sola fila: tres por celda en una fila con todas las columnas de Excel. */
  etiquetasFila: 50_000,
  /** Bytes entre una `<` y la siguiente: una etiqueta con sus atributos y su texto. Una celda llega a 32,767 caracteres. */
  tramo: 256 * 1024,
  /** Caracteres de un formato de número (Excel admite 255): se analiza en cada celda que lo usa. */
  formato: 1_000,
  /** Bytes descomprimidos de las hojas y de lo que lee ExcelJS. */
  descomprimido: 80 * 1024 * 1024,
  /** De eso, lo que ExcelJS carga entero (todo menos las filas), y cuántas etiquetas trae: cada una puede ser un objeto. */
  cargado: 20 * 1024 * 1024,
  etiquetas: 200_000,
  /** Etiquetas de `sharedStrings.xml`, donde lo normal son cuatro por texto. */
  etiquetasTextos: 1_000_000,
  /** Partes dentro del `.xlsx`. */
  partes: 2_000,
  /** Celdas combinadas, contadas desde la columna A: ExcelJS reserva la fila hasta ahí. */
  combinadas: 100_000,
};
/** Las de Excel; ni un `.xlsx` ni un CSV pueden traer más. */
export const MAX_COLUMNAS = 16_384;
/** Las validaciones de datos crean un objeto por cada celda de su rango y no cambian ningún valor. */
const NO_CARGAR = ['dataValidations'];
/** Al leer las filas sobra lo que ya leyó `load`. */
const YA_LEIDO = ['dataValidations', 'cols', 'mergeCells', 'hyperlinks', 'conditionalFormatting', 'extLst'];

const invalido = (mensaje: string): ErrorApi => new ErrorApi(400, 'ARCHIVO_INVALIDO', mensaje);
/**
 * Cortar el historial en cualquier renglón borra datos: cada archivo reemplaza, por TAG, todos los meses entre el primero y el último
 * que trae, y lo que falte queda en 0 (`planearHistorial`). `test/importacion-topes.e2e-spec.ts` prueba las dos formas que sí lo conservan.
 */
const COMO_DIVIDIR = 'Si lo divides, parte la hoja Historial en bloques de meses seguidos, sin repetir un mes entre archivos, o deja todas las filas de cada TAG en un solo archivo; cortada de otra forma se pierden meses guardados.';
export const demasiadasFilas = (): ErrorApi => invalido(`El archivo trae más de ${LIMITES.filas.toLocaleString('en-US')} filas. ${COMO_DIVIDIR}`);
export const demasiadoCatalogo = (): ErrorApi =>
  invalido(`El archivo trae más de ${LIMITES.filasCatalogo.toLocaleString('en-US')} filas entre Calles, Domicilios, Titulares, Vehiculos y Tags: divídelo por titulares, cada uno con sus vehículos y sus TAGs en el mismo archivo.`);
export const demasiadasCeldas = (): ErrorApi => invalido(`El archivo trae demasiadas celdas: quita las columnas que no son de la plantilla. ${COMO_DIVIDIR}`);
const demasiadoGrande = (): ErrorApi => invalido(`El archivo de Excel es demasiado grande al descomprimirse: deja solo las hojas y columnas de la plantilla. ${COMO_DIVIDIR}`);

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
  styles?: { model?: { numFmts?: { formatCode?: string }[] } };
  properties?: { date1904?: boolean };
  definedNames?: unknown[];
}
/** Una fila de ExcelJS: su `model` acepta lo que sale del XML y `values` lo devuelve ya interpretado. */
type FilaExcel = { model: FilaCruda; readonly hasValues: boolean; readonly values: ExcelJS.CellValue[] };
type ClaseFila = new (hoja: ExcelJS.Worksheet, numero: number) => FilaExcel;

/** Los flujos de JSZip son de una versión vieja, sin iterador asíncrono. */
const flujo = (parte: JSZip.JSZipObject): Readable => new Readable().wrap(parte.nodeStream());

const ES_HOJA = /xl\/worksheets\/sheet\d+[.]xml/;
const ES_IMAGEN = /xl\/media\//;
/** Las demás partes que lee `load`. Lo que no está aquí (tablas dinámicas, macros, impresoras) ni se descomprime. */
const LAS_LEE_LOAD = /^\/?(_rels\/[.]rels|docProps\/(app|core)[.]xml|xl\/(workbook|sharedStrings|styles)[.]xml|xl\/_rels\/workbook[.]xml[.]rels)$|xl\/(worksheets\/_rels|theme|drawings|tables|comments\d)/;

/**
 * Copia del libro sin el contenido de `<sheetData>`, sin comentarios XML en las hojas y con las imágenes vacías: es lo que se le da a
 * `load`, así que las filas nunca están enteras en memoria. Cuenta mientras descomprime: el tamaño que declara el zip puede ser falso.
 */
async function sinFilas(zip: JSZip): Promise<Buffer> {
  const copia = new JSZip();
  let descomprimido = 0;
  let cargado = 0;
  let etiquetas = 0;
  for (const parte of Object.values(zip.files)) {
    if (parte.dir) continue;
    if (ES_IMAGEN.test(parte.name)) copia.file(parte.name, 'x');
    const esHoja = ES_HOJA.test(parte.name) && !/_rels\//.test(parte.name);
    if (ES_IMAGEN.test(parte.name) || (!esHoja && !LAS_LEE_LOAD.test(parte.name))) continue;
    const esTextos = parte.name.endsWith('sharedStrings.xml');
    let deTextos = 0;
    let tramo = 0; // desde la última `<`
    const xml: string[] = [];
    const guardar = (t: string) => {
      const n = t.split('<').length - 1;
      cargado += t.length;
      if (esTextos) deTextos += n;
      else etiquetas += n;
      if (cargado > LIMITES.cargado || etiquetas > LIMITES.etiquetas || deTextos > LIMITES.etiquetasTextos) throw demasiadoGrande();
      xml.push(t);
    };
    const recorte = esHoja ? recortar(guardar) : guardar;
    const entrada = flujo(parte);
    for await (const trozo of entrada as AsyncIterable<Buffer>) {
      descomprimido += trozo.length;
      if (descomprimido > LIMITES.descomprimido) throw demasiadoGrande();
      const t = trozo.toString('latin1');
      const primera = t.indexOf('<');
      // Un trozo mide 64 KB o menos: solo puede pasarse un tramo que venga de los anteriores.
      if ((tramo += primera < 0 ? t.length : primera) > LIMITES.tramo) throw demasiadoGrande();
      if (primera >= 0) tramo = t.length - t.lastIndexOf('<');
      recorte(t);
    }
    if (esHoja) recorte('');
    copia.file(parte.name, Buffer.from(xml.join(''), 'latin1'));
  }
  return copia.generateAsync({ type: 'nodebuffer', compression: 'STORE' });
}

const MARCA = /<!--|<!\[CDATA\[|<\?|<sheetData(?=[\s/>])|<\/sheetData(?=[\s>])/;
/** Recibe el XML de una hoja por trozos y pasa a `guardar` todo menos los comentarios y lo que hay dentro de `<sheetData>`. Termina con ''. */
function recortar(guardar: (xml: string) => void): (trozo: string) => void {
  let pendiente = '';
  let dentro = false;
  let cierre = ''; // de un comentario, CDATA o instrucción: ahí un `<` no abre nada
  const pasar = (t: string) => {
    if (t !== '' && !dentro && cierre !== '-->') guardar(t);
  };
  /** Pasa los primeros `n` caracteres pendientes. */
  const avanzar = (n: number) => {
    pasar(pendiente.slice(0, n));
    pendiente = pendiente.slice(n);
  };
  return (trozo) => {
    pendiente += trozo;
    if (trozo === '') return avanzar(pendiente.length);
    for (;;) {
      if (cierre !== '') {
        const fin = pendiente.indexOf(cierre);
        if (fin < 0) return avanzar(Math.max(pendiente.length - cierre.length + 1, 0));
        avanzar(fin + cierre.length);
        cierre = '';
      }
      const marca = MARCA.exec(pendiente);
      if (!marca) return avanzar(Math.max(pendiente.length - 12, 0)); // una marca puede quedar partida entre dos trozos
      avanzar(marca.index);
      if (marca[0] === '<sheetData') {
        const fin = pendiente.indexOf('>') + 1;
        if (fin === 0 && pendiente.length > 10_000) throw demasiadoGrande();
        if (fin === 0) return;
        const vacia = pendiente[fin - 2] === '/';
        avanzar(fin);
        dentro ||= !vacia;
      } else if (marca[0] === '</sheetData') {
        dentro = false;
        avanzar(marca[0].length);
      } else {
        if (marca[0] !== '<!--') avanzar(marca[0].length);
        cierre = marca[0] === '<!--' ? '-->' : marca[0] === '<?' ? '?>' : ']]>';
      }
    }
  };
}

/** Lo que reserva ExcelJS por un rango combinado: sus filas, cada una hasta la última columna del rango. Falla si no es un rango. */
function celdasDe(rango: string): number {
  const m = /^\$?([A-Z]{1,3})\$?(\d{1,7})(?::\$?([A-Z]{1,3})\$?(\d{1,7}))?$/.exec(rango);
  if (!m) throw new Error(`Rango combinado no reconocido: ${rango.slice(0, 50)}`);
  const columna = (letras: string) => [...letras].reduce((n, l) => n * 26 + l.charCodeAt(0) - 64, 0);
  return Math.max(columna(m[3] ?? m[1]), columna(m[1])) * (Math.abs(Number(m[4] ?? m[2]) - Number(m[2])) + 1);
}

/**
 * Las hojas del libro en su orden. `clase` dice contra qué tope cuenta cada una; las que no son de la plantilla (nulo) se leen
 * solo para validarlas, como `load`.
 */
export async function leerHojas(datos: Buffer, clase: (nombre: string) => 'catalogo' | 'historial' | null, texto: (valor: ExcelJS.CellValue) => string): Promise<HojaLeida[]> {
  const firma = Buffer.from('PK\x01\x02', 'latin1'); // una por parte en el directorio del zip
  let partes = 0;
  for (let i = datos.indexOf(firma); i >= 0; i = datos.indexOf(firma, i + 4)) if (++partes > LIMITES.partes) throw demasiadoGrande();
  const zip = await JSZip.loadAsync(datos);
  const libro = new ExcelJS.Workbook();

  // `reconcile` borra del modelo lo que hace falta para interpretar las filas: se toma justo antes.
  const xlsx = libro.xlsx as unknown as { reconcile(modelo: ModeloLibro, opciones: object): void };
  const original = xlsx.reconcile.bind(xlsx);
  let opcionesDeFila: object = {};
  let hojas: { id?: number; ruta: string; ligas: Record<string, string> }[] = [];
  xlsx.reconcile = (modelo, opciones) => {
    const { sharedStrings, styles } = modelo;
    if (styles?.model?.numFmts?.some((f) => (f.formatCode?.length ?? 0) > LIMITES.formato)) throw demasiadoGrande();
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
  await libro.xlsx.load((await sinFilas(zip)) as unknown as ArrayBuffer, { ignoreNodes: NO_CARGAR });

  const auxiliar = new ExcelJS.Workbook().addWorksheet('auxiliar');
  const Fila = auxiliar.getRow(1).constructor as unknown as ClaseFila;
  const unicos = new Map<string, string>(); // TAG y mes se repiten en miles de filas: se guarda una sola copia
  const unico = (t: string): string => {
    // Cuenta también lo repetido: aquí ocupa una vez, pero el resumen de la vista previa lo escribe en cada fila.
    if ((letras += t.length) > LIMITES.texto) throw demasiadoGrande();
    const previo = unicos.get(t);
    if (previo === undefined) unicos.set(t, t);
    return previo ?? t;
  };
  let letras = 0;
  let celdas = 0;
  const contar = (n: number) => {
    if ((celdas += n) > LIMITES.celdas) throw demasiadasCeldas();
  };
  let total = 0;
  let catalogo = 0;
  const leidas = new Map<number, string[][]>();
  for (const { id, ruta, ligas } of hojas) {
    const hoja = id === undefined ? undefined : libro.getWorksheet(id);
    const tipo = hoja === undefined ? null : clase(hoja.name);
    const guardar = hoja !== undefined && tipo !== null;
    const opciones = { ...opcionesDeFila, hyperlinkMap: ligas };
    const filas = new Map<number, string[]>();
    const xform = new WorksheetXform({ maxCols: MAX_COLUMNAS, ignoreNodes: YA_LEIDO });
    const lista = xform.map.sheetData;
    // Un XML con dos `<sheetData>` (Excel no lo produce) junta las filas de los dos; `load` se quedaba con el último.
    const cerrar = lista.parseClose.bind(lista);
    const escribir = lista.parseText.bind(lista);
    const abrir = lista.parseOpen.bind(lista);
    let deLaFila = 0;
    let etiquetas = 0;
    lista.parseOpen = (nodo) => {
      if (++etiquetas > LIMITES.etiquetasFila) throw demasiadoGrande();
      return abrir(nodo);
    };
    lista.parseText = (t) => {
      if ((deLaFila += t.length) > LIMITES.textoFila) throw demasiadoGrande();
      escribir(t);
    };
    lista.parseClose = (nombre) => {
      const sigue = cerrar(nombre);
      const cruda = lista.model?.pop();
      if (cruda) {
        deLaFila = 0;
        etiquetas = 0;
        cruda.cells = cruda.cells.filter(Boolean);
        lista.childXform.reconcile(cruda, opciones);
        cruda.style = undefined; // `Fila` lo copiaría entero en cada fila, y no cambia valores
        const fila = new Fila(auxiliar, cruda.number);
        fila.model = cruda;
        // Un número de fila repetido reemplaza al anterior, como en `load`.
        if (!guardar) return sigue;
        if (!fila.hasValues) filas.delete(cruda.number);
        else {
          const { values } = fila;
          contar(values.length);
          const leida: string[] = [];
          values.forEach((v, columna) => {
            try {
              leida[columna - 1] = unico(texto(v));
            } catch (e) {
              if (e instanceof ErrorApi) throw e;
              throw invalido(`La fila ${cruda.number} de la hoja ${hoja.name} trae una celda que no se puede leer: revisa sus fechas.`);
            }
          });
          filas.set(cruda.number, leida);
          if (total + filas.size > LIMITES.filas) throw demasiadasFilas();
          if (tipo === 'catalogo' && catalogo + filas.size > LIMITES.filasCatalogo + 4) throw demasiadoCatalogo(); // + los 4 encabezados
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
      contar(Math.max(Number(c.col) - fila.length, 0));
      fila[Number(c.col) - 1] = unico(filas.get(Number(maestra.row))?.[Number(maestra.col) - 1] ?? '');
      filas.set(r.number, fila);
    }));
    total += filas.size;
    if (tipo === 'catalogo') catalogo += filas.size;
    const numeros = [...filas.keys()].filter((n) => n >= 1);
    if (numeros.some((n, i) => i > 0 && n < numeros[i - 1])) numeros.sort((a, b) => a - b);
    leidas.set(hoja.id, numeros.map((n) => filas.get(n) as string[]));
  }
  return libro.worksheets.filter((w) => leidas.has(w.id)).map((w) => ({ nombre: w.name, filas: leidas.get(w.id) as string[][] }));
}
