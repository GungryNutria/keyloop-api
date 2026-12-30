import ExcelJS from 'exceljs';
import { ErrorApi } from '../../comun/error-api';
import { normalizarTexto } from '../../core/unidad';
import { demasiadasCeldas, demasiadasFilas, demasiadoCatalogo, HojaLeida, leerHojas, LIMITES, MAX_COLUMNAS } from './lector-xlsx';

export type Hoja = 'Calles' | 'Domicilios' | 'Titulares' | 'Vehiculos' | 'Tags' | 'Historial';

/** La plantilla de importación (REQ-42): una hoja por tipo de dato; `*` marca las columnas obligatorias. */
export const PLANTILLA: Record<Hoja, { columnas: string[]; obligatorias: string[] }> = {
  Calles: { columnas: ['nombre', 'clave_corta', 'colonia'], obligatorias: ['nombre', 'clave_corta'] },
  // Spec 058 (E2): el catálogo de colonias, calles, edificios y casas. Opcional; se puede volver a subir y lo que ya existe conserva su id.
  Domicilios: { columnas: ['colonia', 'calle', 'edificio', 'interior', 'dentro_fraccionamiento'], obligatorias: ['calle', 'interior'] },
  Titulares: {
    columnas: ['clave_externa', 'tipo', 'nombre', 'celular', 'correo', 'calle', 'edificio', 'interior', 'tenencia', 'razon_social', 'con_factura', 'escuela', 'puesto', 'alumno', 'nivel', 'dependencia_motivo', 'comentarios', 'colonia', 'domicilio_id'],
    obligatorias: ['clave_externa', 'tipo', 'nombre'],
  },
  // Campos opcionales (2026-11-27): el vehículo solo exige su titular (marca y placas se advierten si faltan las dos); `marca_modelo` de Tags solo liga el TAG a un vehículo sin placas.
  Vehiculos: { columnas: ['titular', 'marca_modelo', 'placas'], obligatorias: ['titular'] },
  Tags: { columnas: ['numero', 'titular', 'placas', 'pagado_hasta', 'estatus', 'marca_modelo'], obligatorias: ['numero', 'titular'] },
  // Spec 015 (R-1, D-4): meses pagados por TAG y mes, solo conteos. Opcional; un archivo con solo esta hoja es válido.
  Historial: { columnas: ['tag', 'mes', 'meses_pagados'], obligatorias: ['tag', 'mes', 'meses_pagados'] },
};

/** Otros nombres con los que se reconoce una columna: los de la lista de domicilios que se descarga. */
const ALIAS: Partial<Record<Hoja, Record<string, string>>> = { Domicilios: { departamento: 'interior', dentro: 'dentro_fraccionamiento', dentro_del_fraccionamiento: 'dentro_fraccionamiento' } };

export const HOJAS = Object.keys(PLANTILLA) as Hoja[];

/** Estatus que acepta la importación en la hoja Tags. */
export const ESTATUS_CONOCIDOS = ['OK', 'AVISAR', 'MOROSO', 'SUSPENDER', 'SACAR', 'CANCELAR'];

export interface FilaLeida {
  hoja: Hoja;
  /** Número de fila del archivo (la 1 es el encabezado). */
  fila: number;
  v: Record<string, string>;
}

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

/** CSV con comillas dobles y comas o punto y coma. */
function leerCsv(contenido: string): string[][] {
  const lineas: string[][] = [];
  let campo = '';
  let fila: string[] = [];
  let entre = false;
  let celdas = 0;
  const salto = contenido.indexOf('\n');
  const primera = salto < 0 ? contenido : contenido.slice(0, salto);
  const sep = primera.split(';').length > primera.split(',').length ? ';' : ',';
  for (let i = 0; i < contenido.length; i++) {
    const c = contenido[i];
    if (entre) {
      if (c === '"' && contenido[i + 1] === '"') { campo += '"'; i++; }
      else if (c === '"') entre = false;
      else campo += c;
    } else if (c === '"') entre = true;
    else if (c === sep) {
      fila.push(campo.trim());
      campo = '';
      if (fila.length > MAX_COLUMNAS) throw new ErrorApi(400, 'ARCHIVO_INVALIDO', 'Una fila del CSV trae demasiadas columnas.');
    }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && contenido[i + 1] === '\n') i++;
      fila.push(campo.trim());
      if (fila.some((x) => x !== '')) {
        lineas.push(fila);
        celdas += fila.length;
      }
      if (lineas.length > LIMITES.filas) throw demasiadasFilas();
      if (celdas > LIMITES.celdas) throw demasiadasCeldas();
      fila = [];
      campo = '';
    } else campo += c;
  }
  fila.push(campo.trim());
  if (fila.some((x) => x !== '')) lineas.push(fila);
  return lineas;
}

function aFilas(hoja: Hoja, tabla: string[][]): FilaLeida[] {
  const columnas = Array.from(tabla[0], (x) => ALIAS[hoja]?.[encabezado(x ?? '')] ?? encabezado(x ?? ''));
  const faltan = PLANTILLA[hoja].obligatorias.filter((c) => !columnas.includes(c));
  if (faltan.length > 0) {
    throw new ErrorApi(400, 'ARCHIVO_INVALIDO', `A la hoja ${hoja} le faltan columnas: ${faltan.join(', ')}.`, { campos: faltan.map((c) => ({ campo: `${hoja}.${c}`, codigo: 'falta', mensaje: 'Falta la columna.' })) });
  }
  // Si un encabezado se repite vale su última columna. Las que no son de la plantilla solo cuentan para saber si la fila trae algo.
  const ultima = new Map(columnas.map((c, j) => [c, j]));
  const vigente = columnas.map((c, j) => ultima.get(c) === j);
  const posiciones = PLANTILLA[hoja].columnas.map((c) => [c, columnas.lastIndexOf(c)] as const);
  const filas: FilaLeida[] = [];
  for (let i = 1; i < tabla.length; i++) {
    const celdas = tabla[i];
    if (!celdas.some((x, j) => vigente[j] && x !== '')) continue;
    const v: Record<string, string> = {};
    for (const [c, j] of posiciones) v[c] = celdas[j] ?? '';
    filas.push({ hoja, fila: i + 1, v });
  }
  return filas;
}

function hojaDeCsv(cabecera: string[], forzada?: string): Hoja {
  if (forzada) {
    const h = HOJAS.find((x) => encabezado(x) === encabezado(forzada));
    if (h) return h;
  }
  const columnas = cabecera.map(encabezado);
  // Gana la hoja con todas sus obligatorias y, en empate, la que reconoce más columnas (Vehiculos y Tags comparten `titular`).
  const mejor = HOJAS.map((h) => ({ h, n: PLANTILLA[h].obligatorias.filter((c) => columnas.includes(c)).length / PLANTILLA[h].obligatorias.length, k: PLANTILLA[h].columnas.filter((c) => columnas.includes(c)).length })).sort((a, b) => b.n - a.n || b.k - a.k)[0];
  if (mejor.n < 1) throw new ErrorApi(400, 'ARCHIVO_INVALIDO', 'No se reconoce el tipo de datos del CSV por sus encabezados.');
  return mejor.h;
}

/** Lee un `.xlsx` (todas las hojas de la plantilla que traiga) o un `.csv` (una sola hoja, por sus encabezados o por `hoja`). */
export async function leerArchivo(datos: Buffer, nombre: string, hojaCsv?: string): Promise<FilaLeida[]> {
  const filas = await leerFilas(datos, nombre, hojaCsv);
  if (filas.reduce((n, f) => (f.hoja === 'Historial' ? n : n + 1), 0) > LIMITES.filasCatalogo) throw demasiadoCatalogo();
  return filas;
}

function claseDe(nombre: string): 'catalogo' | 'historial' | null {
  const hoja = HOJAS.find((h) => encabezado(nombre) === encabezado(h));
  return hoja === undefined ? null : hoja === 'Historial' ? 'historial' : 'catalogo';
}

async function leerFilas(datos: Buffer, nombre: string, hojaCsv?: string): Promise<FilaLeida[]> {
  if (/\.csv$/i.test(nombre)) {
    const crudo = datos.toString('utf8');
    const tabla = leerCsv(crudo.charCodeAt(0) === 0xfeff ? crudo.slice(1) : crudo);
    if (tabla.length === 0) throw new ErrorApi(400, 'ARCHIVO_INVALIDO', 'El archivo está vacío.');
    return aFilas(hojaDeCsv(tabla[0], hojaCsv), tabla);
  }
  if (!/\.xlsx$/i.test(nombre)) throw new ErrorApi(400, 'ARCHIVO_INVALIDO', 'El archivo debe ser .xlsx o .csv.');
  let hojas: HojaLeida[];
  try {
    hojas = await leerHojas(datos, claseDe, texto);
  } catch (e) {
    if (e instanceof ErrorApi) throw e;
    throw new ErrorApi(400, 'ARCHIVO_INVALIDO', 'No se pudo leer el archivo de Excel.');
  }
  const filas: FilaLeida[] = [];
  for (const hoja of HOJAS) {
    const tabla = hojas.find((h) => encabezado(h.nombre) === encabezado(hoja))?.filas;
    if (!tabla?.[0]?.length) continue;
    // Sin spread: con ~150k filas (hoja Historial, spec 015 AC-11) `push(...x)` agota la pila.
    for (const f of aFilas(hoja, tabla)) filas.push(f);
  }
  if (hojas.length === 0) {
    throw new ErrorApi(400, 'ARCHIVO_INVALIDO', `El archivo no trae ninguna hoja de la plantilla (${HOJAS.join(', ')}).`);
  }
  return filas;
}

/** El archivo de la plantilla vacía, con una fila de ejemplo ficticia por hoja. */
export async function construirPlantilla(): Promise<Buffer> {
  const libro = new ExcelJS.Workbook();
  const ejemplos: Record<Hoja, string[]> = {
    Calles: ['Calle Uno', 'UNO', ''],
    Domicilios: ['', 'Calle Uno', 'Torre B', '204', 'Sí'],
    Titulares: ['R-0001', 'residente', 'María Ejemplo', '8710000001', '', 'Calle Uno', 'Torre B', '204', 'propietario', '', '', '', '', '', '', '', '', '', ''],
    Vehiculos: ['R-0001', 'Auto Demo', 'ABC-123-A'],
    Tags: ['10000001', 'R-0001', 'ABC-123-A', '2026-11', 'OK', ''],
    Historial: ['10000001', '2025-10', '1'],
  };
  for (const hoja of HOJAS) {
    const ws = libro.addWorksheet(hoja);
    ws.addRow(PLANTILLA[hoja].columnas);
    ws.addRow(ejemplos[hoja]);
    ws.getRow(1).font = { bold: true };
  }
  return Buffer.from(await libro.xlsx.writeBuffer());
}
