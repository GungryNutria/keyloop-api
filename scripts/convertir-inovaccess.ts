/**
 * Convierte el Excel de INOVACCESS (hojas RESIDENTES, proveedores y ESCOLAR 2026) a la plantilla de importación de Keyloop.
 *
 * Se corre FUERA de la app y fuera del repo, sobre la copia descifrada del Excel real (E-4): el archivo real y la
 * plantilla resultante no se versionan. En el repo solo se prueba con `test/fixtures/inovaccess-ficticio.xlsx`.
 *
 *   npx ts-node scripts/convertir-inovaccess.ts <entrada.xlsx> <plantilla-keyloop.xlsx> [--ciclo-fin AAAA-MM] [--ultimo-mes AAAA-MM] [--lista-correcciones <archivo.csv>] [--especiales <tags.txt>] [--solo-historial]
 *
 * Reglas [E-inf; las valida Aron en la vista previa de la importación]:
 * - `RESIDENTES` y `proveedores`: pagado hasta = primer mes con pago + MESES − 1; sin pagos queda vacío (SIN PAGO).
 * - `MESES ANTERIOR` no se suma; solo se cuenta en el reporte.
 * - `ESCOLAR 2026`: pagado hasta = fin del ciclo (`--ciclo-fin`) si el STATUS no es SACAR ni CANCELAR. TODO: Verify con Aron.
 * - Las filas de `RESIDENTES` (una por TAG) se agrupan en un titular por nombre y teléfono normalizados.
 * - REVISIÓN y DIF MESES se ignoran. El ESTATUS pasa tal cual (SACAR y CANCELAR fijan el estado administrativo al importar).
 * - `Vehiculo(s)`: varios separados por ; o /. Las placas se detectan por el patrón de placa mexicana y van aparte, en mayúsculas.
 *   La marca se identifica con un catálogo (alias y errores típicos, sin mayúsculas ni acentos; ver `vehiculos-mx.ts`); si no viene
 *   marca pero sí un modelo conocido, se infiere la marca; si no viene modelo, el modelo queda igual a la marca. Una marca que no
 *   se reconoce se conserva con el texto original sin las placas (hasta 80 caracteres) y se reporta como advertencia [P-OPC-2].
 *   Placa = última palabra alfanumérica de 4 a 8 caracteres con dígito que no sea año ni modelo con número; sin placa, las placas
 *   van vacías (ya no "SIN PLACAS"): la importación reconoce ese vehículo por titular, marca y orden. Un vehículo sin texto ni placas no se escribe.
 * - Campos opcionales (2026-11-27): la `clave_externa` es estable: R-, P- o E- más los 12 primeros caracteres hexadecimales del sha256
 *   de nombre y teléfono normalizados, así que dos versiones del Excel dan la misma clave al mismo titular aunque cambie el orden de
 *   las filas. Un TAG que es el único de su fila y va con un vehículo sin placas lleva su `marca_modelo` en la hoja `Tags` (la
 *   importación lo liga a ese vehículo). Un correo inválido sale vacío y va a la lista de correcciones.
 * - Encabezados de mes: AAAA-MM o el nombre del mes sin año (MARZO, ABRIL..., SEPT/SETIEMBRE; sin distinguir mayúsculas ni acentos). Sin año, el
 *   año sale de la secuencia (suma uno cuando el mes retrocede) anclada con `--ultimo-mes AAAA-MM` (mes de la última columna, obligatorio en ese
 *   caso). Las columnas deben ser consecutivas; si no, el script aborta. El reporte trae el rango detectado por hoja.
 * - `--lista-correcciones`: CSV (hoja, fila, motivo, tag) solo con lo que Aron debe corregir: TAG sin 8 dígitos o repetido, fila sin TAG,
 *   celular inválido y correo inválido. Sin nombres, celulares ni correos.
 *   Las celdas de correo, celular y TAG con "0", "-", N/A, S/N, NO, NINGUNO, SIN CORREO, SIN TEL... cuentan como vacías, sin advertencia de inválido.
 * - TAG repetido (decisión de Edgardo, 2026-11-28): dentro de la misma hoja gana la primera fila. Si está en RESIDENTES y en proveedores,
 *   gana proveedores: el de RESIDENTES se omite con la corrección "El TAG también está en proveedores; se queda con el proveedor". Los demás
 *   cruces (escolares contra otros) siguen con "gana el primero" en el orden RESIDENTES, proveedores, ESCOLAR 2026.
 * - ESTATUS (2026-11-28): CORRECTO se toma como OK [P]; un texto que no es un estatus conocido (una nota) sale vacío y va a la lista de correcciones. PUESTO: "docente o personal escolar" es docente [P]; uno desconocido sale vacío.
 * - `RESIDENTES` no trae tenencia ni nivel escolar: se usa una columna TENENCIA / NIVEL si existe y, si no, quedan vacías (no se inventa
 *   la tenencia; un dato opcional vacío no es error en la importación).
 * - Hoja `Historial` (spec 015, D-5): por cada TAG que entró a `Tags` desde RESIDENTES (primera fila en repetidos, sin los que
 *   gana proveedores; una celda con varios TAGs da los mismos conteos a cada uno), una fila (tag, mes, meses_pagados) por columna
 *   de mes desde marzo 2022 con un entero de 1 a 120. Solo conteos: nunca nombre, teléfono, correo ni domicilio. Una celda con
 *   texto, decimal, negativo o mayor que 120 no entra y va a la lista de correcciones. Con celdas válidas, el pagado hasta que
 *   `pagadoHastaDesdeColumnas` saca del historial del TAG es el de su fila en `Tags` (una sola interpretación de las columnas).
 *   `--solo-historial` escribe solo esa hoja (en producción los TAGs ya están importados).
 * - Celdas de mes (2026-12-22, `leerCeldaMeses`): un entero de 1 a 120 (nativo o texto) vale ese número. Una fila con varios TAGs puede
 *   traer "a;a;…;a" (un valor por TAG; en el R9, 1,533 de 1,534 celdas así repiten el valor): todos iguales valen a meses por
 *   TAG, con espacios y un ; final tolerados. La cantidad de valores no siempre es la de TAGs, así que no se lee por posición.
 *   Valores distintos ("1;2"), texto, decimal, negativo, mayor que 120 o error de Excel (#N/A, #REF!, fórmula sin
 *   resultado guardado): la celda no cuenta, con advertencia y corrección (hoja, fila, mes, motivo y TAGs de 8 dígitos;
 *   nunca el texto de la celda). Ninguna celda con dato se descarta sin rastro. Historial usa la misma lectura.
 * - `--especiales <tags.txt>` (decisión del Chief, 2026-12-22): TAGs de `proveedores` que son personal especial (no pagan servicio). Se
 *   marcan por número de TAG y no por fila, porque las filas cambian entre versiones del Excel. El archivo trae números de 8 dígitos
 *   separados por espacios, comas o renglones y, como el Excel, no se versiona. Deben venir todos los TAGs del titular: si solo viene
 *   una parte, el script aborta. Nada se infiere: una fila sin meses que no está en la lista sigue como proveedor sin pago. Conservan su
 *   clave externa de proveedor (`P-`) para que reimportar reconozca al titular, y se reportan en `sinCobro`, no en `sinPago`.
 * - Reporte `sinPago` (obligatorio antes de cada importación): TAGs que salen con pagado hasta vacío, por hoja y motivo, más
 *   los que salen con fecha pero con alguna celda ilegible. Si el libro trae `CARGA PANEL VIGENTE` (columna Card No.), el
 *   reporte `cargaPanel` cruza sus tarjetas contra la plantilla. Solo conteos.
 */
import ExcelJS from 'exceljs';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { normalizarCorreo } from '../src/core/contacto';
import { MAX_MESES_CELDA, MES_INICIO_HISTORIAL } from '../src/core/historial-pagos';
import { compararMeses, normalizarMes, sumarMeses } from '../src/core/meses';
import { claveAgrupacionTitular, estadoAdminDesdeEstatus, pagadoHastaDesdeColumnas } from '../src/core/precalculo-inovaccess';
import { normalizarTexto } from '../src/core/unidad';

import { ESTATUS_CONOCIDOS, HOJAS, PLANTILLA } from '../src/modulos/importacion/plantilla';
import { interpretarVehiculos } from './vehiculos-mx';

export interface Advertencia {
  hoja: string;
  fila: number;
  motivo: string;
}

/** Problema que Aron debe corregir en el Excel: solo ubicación y motivo, sin nombres ni celulares. */
export interface Correccion {
  hoja: string;
  fila: number;
  motivo: string;
  tag: string;
}

export interface Reporte {
  filasLeidas: { residentes: number; proveedores: number; escolares: number };
  titulares: number;
  tags: number;
  vehiculos: number;
  /** De los vehículos: con marca reconocida en el texto. */
  vehiculosConMarca: number;
  /** De los vehículos: sin marca en el texto, pero la marca se infirió de un modelo conocido. */
  vehiculosMarcaInferida: number;
  /** De los vehículos: sin modelo, así que el modelo quedó igual a la marca (subconjunto de `vehiculosConMarca`). */
  vehiculosModeloIgualMarca: number;
  /** De los vehículos: marca no reconocida (se conserva el texto original sin las placas, con advertencia). */
  vehiculosSinIdentificar: number;
  /** De los vehículos: sin placas reconocibles; se cargan con las placas vacías. */
  vehiculosSinPlacas: number;
  calles: number;
  filasSinTag: number;
  tagsRepetidos: number;
  telefonosInvalidos: number;
  /** Correos que no tienen un formato válido: salen vacíos y van a la lista de correcciones. */
  correosInvalidos: number;
  filasConMesesAnterior: number;
  /** Rango de meses detectado en los encabezados de cada hoja. */
  mesesDetectados: { residentes: RangoMeses; proveedores: RangoMeses; escolares: RangoMeses };
  filasSinPagos: number;
  /** Hoja Historial (spec 015): filas escritas, TAGs con historial, celdas que no entraron y celdas anteriores a marzo 2022. */
  historial: { filas: number; tags: number; celdasInvalidas: number; anterioresA2022: number };
  /** Celdas de mes con dato que no se pudieron leer (no cuentan para el pagado hasta). */
  celdasMesIlegibles: number;
  /** TAGs de la plantilla con pagado hasta vacío, por hoja y motivo. */
  sinPago: Record<HojaOrigen, Partial<Record<MotivoSinPago, number>>>;
  /** Personal especial marcado con `--especiales`: no cuenta en `sinPago`. Queda sin cobro si su precio en la privada es $0. */
  sinCobro: { titulares: number; tags: number; tagsConMeses: number; tagsNoEncontrados: number };
  /** TAGs con pagado hasta pero con alguna celda de mes ilegible en su fila (la fecha puede salir corta). */
  conCeldasIlegibles: Record<HojaOrigen, number>;
  /** Cruce con CARGA PANEL VIGENTE; null si el libro no trae esa hoja. */
  cargaPanel: CruceCargaPanel | { sinColumnaCardNo: true } | null;
  advertencias: Advertencia[];
  correcciones: Correccion[];
}

/** Por qué un TAG sale con pagado hasta vacío. */
export type MotivoSinPago = 'sinMeses' | 'celdasIlegibles' | 'escolarSinCicloFin' | 'escolarCancelado';
export type HojaOrigen = 'residentes' | 'proveedores' | 'escolares';

export interface CruceCargaPanel {
  /** Tarjetas de 8 dígitos (distintas) en la columna Card No. de CARGA PANEL VIGENTE. */
  tarjetas: number;
  /** Valores de la columna que no son un TAG de 8 dígitos (no se cruzan). */
  noLeidas: number;
  /** De las tarjetas: salen en la plantilla con pagado hasta vacío, por hoja de origen. */
  sinPago: Record<HojaOrigen, number>;
  /** De las tarjetas: personal especial (`--especiales`). */
  sinCobro: number;
  /** De las tarjetas: no salen en la hoja Tags de la plantilla. */
  noConvertidas: number;
}

export interface RangoMeses {
  /** Primer y último mes de las columnas de mes de la hoja (AAAA-MM), o null si no hay columnas de mes. */
  primero: string | null;
  ultimo: string | null;
  columnas: number;
}

export interface Opciones {
  /** Mes de la última columna de mes (AAAA-MM). Obligatorio si los encabezados de mes no traen año (MARZO, ABRIL...). */
  ultimoMes?: string;
  /** Mes en que termina el ciclo escolar vigente (AAAA-MM). */
  cicloFin?: string;
  /** TAGs de `proveedores` que son personal especial. */
  especiales?: string[];
  /** Escribe solo la hoja Historial (spec 015). */
  soloHistorial?: boolean;
}

type Valor = string | number | Date | null | undefined | ExcelJS.CellValue;

const texto = (v: Valor): string => {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') {
    if ('result' in v) return texto(v.result as Valor);
    if ('richText' in v) return v.richText.map((r) => r.text).join('').trim();
    if ('text' in v) return String(v.text).trim();
    return '';
  }
  return String(v).trim();
};
const clave = (x: string): string => normalizarTexto(x).replace(/[^a-z0-9]+/g, ' ').trim();
const MES = /^(\d{4})-(0[1-9]|1[0-2])(-\d{2})?$/;
const NOMBRES_MES: Record<string, number> = {
  enero: 1, febrero: 2, marzo: 3, abril: 4, mayo: 5, junio: 6, julio: 7, agosto: 8,
  septiembre: 9, setiembre: 9, sept: 9, sep: 9, octubre: 10, noviembre: 11, diciembre: 12,
};

/** Lectura de una celda de mes: vacía (null), meses por TAG o ilegible con su razón (sin el texto de la celda). */
export type LecturaMeses = null | { meses: number } | { ilegible: string };

/** Un error de Excel (#N/A, #REF!...) o una fórmula sin resultado guardado: `texto` los leería como celda vacía. */
function errorDeCelda(v: Valor): string | null {
  if (!v || typeof v !== 'object' || v instanceof Date) return null;
  if ('error' in v) return 'trae un error de Excel';
  if ('formula' in v || 'sharedFormula' in v) {
    const r = (v as { result?: unknown }).result;
    if (r === undefined || r === null) return 'es una fórmula sin resultado guardado';
    if (typeof r === 'object' && 'error' in r) return 'trae un error de Excel';
  }
  return null;
}

/**
 * Celda de mes de RESIDENTES, proveedores o Historial: un entero de 1 a `MAX_MESES_CELDA` (nativo o texto) vale ese número;
 * "a;a;…;a" con todos los valores iguales vale a meses por TAG (espacios y un ; final tolerados). Valores distintos, texto,
 * decimales, negativos, más de `MAX_MESES_CELDA` y errores de Excel: ilegible.
 */
export function leerCeldaMeses(v: Valor): LecturaMeses {
  const error = errorDeCelda(v);
  if (error) return { ilegible: error };
  const crudo = texto(v);
  if (crudo === '' || esMarcadorVacio(crudo)) return null;
  const partes = crudo.split(';').map((p) => p.trim());
  if (partes.length > 1 && partes[partes.length - 1] === '') partes.pop();
  const numeros = partes.map((p) => (p === '' ? NaN : Number(p)));
  if (numeros.some((n) => !Number.isFinite(n))) return { ilegible: 'no es un número' };
  if (numeros.some((n) => n !== numeros[0])) return { ilegible: 'trae valores distintos por TAG' };
  if (numeros[0] === 0) return null; // "0;0" es "0" por TAG: sin pago, como la celda "0"
  if (numeros[0] < 0) return { ilegible: 'es negativo' };
  if (!Number.isInteger(numeros[0])) return { ilegible: 'no es un entero' };
  if (numeros[0] > MAX_MESES_CELDA) return { ilegible: `pasa de ${MAX_MESES_CELDA} meses` };
  return { meses: numeros[0] };
}

interface Hoja {
  filas: { numero: number; v: Record<string, Valor> }[];
  /** Encabezados de mes (AAAA-MM) en el orden del archivo. */
  meses: string[];
}

/** Busca el renglón de encabezados (el que trae NOMBRE y TAG, aunque no sea el primero) y lee la hoja como tabla. */
function leerHoja(ws: ExcelJS.Worksheet | undefined, ultimoMes?: string): Hoja {
  if (!ws) return { filas: [], meses: [] };
  let cabecera = 0;
  for (let n = 1; n <= Math.min(20, ws.rowCount) && !cabecera; n++) {
    const celdas = (ws.getRow(n).values as Valor[]).map((c) => clave(texto(c)));
    if (celdas.includes('nombre') && celdas.includes('tag')) cabecera = n;
  }
  if (!cabecera) return { filas: [], meses: [] };
  const encabezados: string[] = [];
  const meses: string[] = [];
  const conNombre: { col: number; num: number }[] = [];
  ws.getRow(cabecera).eachCell({ includeEmpty: false }, (celda, col) => {
    const t = texto(celda.value);
    if (MES.test(t)) {
      encabezados[col] = normalizarMes(t);
      meses.push(normalizarMes(t));
    } else if (clave(t) in NOMBRES_MES) conNombre.push({ col, num: NOMBRES_MES[clave(t)] });
    else encabezados[col] = clave(t);
  });
  if (conNombre.length > 0) {
    // Encabezados sin año (MARZO, ABRIL...): el año sale de la secuencia, anclada al último mes que indica el usuario.
    if (!ultimoMes) throw new Error(`La hoja "${ws.name}" trae encabezados de mes sin año (${conNombre.length} columnas): indica el mes de la última columna con --ultimo-mes AAAA-MM.`);
    for (let i = 1; i < conNombre.length; i++) {
      if ((conNombre[i].num - conNombre[i - 1].num + 12) % 12 !== 1) {
        throw new Error(`La hoja "${ws.name}": las columnas de mes no son consecutivas (en la columna ${conNombre[i].col} el mes ${conNombre[i].num} no sigue al ${conNombre[i - 1].num}).`);
      }
    }
    if (normalizarMes(ultimoMes).slice(5) !== String(conNombre[conNombre.length - 1].num).padStart(2, '0')) {
      throw new Error(`La hoja "${ws.name}": la última columna de mes no es el mes de --ultimo-mes ${ultimoMes}.`);
    }
    conNombre.forEach(({ col }, i) => {
      const mes = sumarMeses(normalizarMes(ultimoMes), i - (conNombre.length - 1));
      encabezados[col] = mes;
      meses.push(mes);
    });
  }
  const filas: Hoja['filas'] = [];
  for (let n = cabecera + 1; n <= ws.rowCount; n++) {
    const v: Record<string, Valor> = {};
    ws.getRow(n).eachCell({ includeEmpty: false }, (celda, col) => {
      if (encabezados[col]) v[encabezados[col]] = celda.value;
    });
    if (Object.values(v).some((x) => texto(x) !== '')) filas.push({ numero: n, v });
  }
  return { filas, meses };
}

const primero = (v: Record<string, Valor>, ...nombres: string[]): string => {
  for (const n of nombres) if (texto(v[n]) !== '') return texto(v[n]);
  return '';
};

const MARCADORES_VACIO = new Set(['0', '-', '--', '.', 'n/a', 'na', 's/n', 'sn', 'no', 'ninguno', 'sincorreo', 'sintel', 'sintelefono']);
/** Marcadores de "no hay dato" (0, -, N/A, SIN CORREO...), sin distinguir mayúsculas, acentos ni espacios: cuentan como celda vacía. */
export const esMarcadorVacio = (x: string): boolean => MARCADORES_VACIO.has(normalizarTexto(x).replace(/\s+/g, ''));

function telefono(x: string): string | null {
  if (esMarcadorVacio(x)) return null;
  let d = x.replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('52')) d = d.slice(2);
  return d.length === 10 ? d : null;
}

/** Clave externa estable de un titular: no depende del orden de las filas del Excel (REQ-128). */
export function claveExterna(prefijo: 'R' | 'P' | 'E', nombre: string, telefono: string): string {
  return `${prefijo}-${createHash('sha256').update(claveAgrupacionTitular(nombre, telefono)).digest('hex').slice(0, 12)}`;
}

function claveCorta(nombre: string, usadas: Set<string>): string {
  const palabras = clave(nombre).split(' ').filter((p) => !['calle', 'avenida', 'av', 'privada', 'paseo', 'de', 'la', 'del'].includes(p));
  const base = (palabras[0] ?? 'CALLE').toUpperCase().slice(0, 8);
  let c = base;
  for (let i = 2; usadas.has(c); i++) c = `${base.slice(0, 7)}${i}`;
  usadas.add(c);
  return c;
}

export async function convertir(entrada: Buffer, opciones: Opciones = {}): Promise<{ plantilla: Buffer; reporte: Reporte }> {
  const libro = new ExcelJS.Workbook();
  await libro.xlsx.load(entrada as unknown as ArrayBuffer);
  const hoja = (n: string) => libro.worksheets.find((w) => clave(w.name) === clave(n));
  const residentes = leerHoja(hoja('RESIDENTES'), opciones.ultimoMes);
  const proveedores = leerHoja(hoja('proveedores'), opciones.ultimoMes);
  const escolares = leerHoja(hoja('ESCOLAR 2026'), opciones.ultimoMes);
  const rango = (h: Hoja): RangoMeses => ({ primero: h.meses[0] ?? null, ultimo: h.meses[h.meses.length - 1] ?? null, columnas: h.meses.length });

  const reporte: Reporte = {
    filasLeidas: { residentes: residentes.filas.length, proveedores: proveedores.filas.length, escolares: escolares.filas.length },
    titulares: 0, tags: 0, vehiculos: 0, vehiculosConMarca: 0, vehiculosMarcaInferida: 0, vehiculosModeloIgualMarca: 0, vehiculosSinIdentificar: 0, vehiculosSinPlacas: 0, calles: 0, filasSinTag: 0, tagsRepetidos: 0, telefonosInvalidos: 0, correosInvalidos: 0, filasConMesesAnterior: 0, mesesDetectados: { residentes: rango(residentes), proveedores: rango(proveedores), escolares: rango(escolares) }, filasSinPagos: 0, historial: { filas: 0, tags: 0, celdasInvalidas: 0, anterioresA2022: 0 },
    celdasMesIlegibles: 0, sinPago: { residentes: {}, proveedores: {}, escolares: {} }, sinCobro: { titulares: 0, tags: 0, tagsConMeses: 0, tagsNoEncontrados: 0 }, conCeldasIlegibles: { residentes: 0, proveedores: 0, escolares: 0 }, cargaPanel: null, advertencias: [], correcciones: [],
  };
  const contarSinPago = (origen: HojaOrigen, motivo: MotivoSinPago, n: number) => {
    reporte.sinPago[origen][motivo] = (reporte.sinPago[origen][motivo] ?? 0) + n;
  };
  const avisar = (h: string, fila: number, motivo: string) => reporte.advertencias.push({ hoja: h, fila, motivo });
  const corregir = (h: string, fila: number, motivo: string, crudo = '') => {
    // Solo TAGs de 8 dígitos: la celda TAG puede traer texto libre que no debe copiarse a la lista ni a la consola.
    const tag = crudo.split('/').filter((t) => /^\d{8}$/.test(t)).join('/');
    reporte.correcciones.push({ hoja: h, fila, motivo, tag });
    avisar(h, fila, tag ? `${motivo} (TAG ${tag})` : motivo);
  };
  const celularInvalido = (h: string, fila: number, tel: string | null) => {
    if (tel) return;
    reporte.telefonosInvalidos++;
    reporte.correcciones.push({ hoja: h, fila, motivo: 'Celular vacío o inválido (no tiene 10 dígitos).', tag: '' });
  };
  /** El correo válido (recortado y en minúsculas) o vacío; uno mal escrito va a la lista de correcciones, sin escribirlo. */
  const correoDe = (h: string, fila: number, crudo: string): string => {
    if (crudo === '' || esMarcadorVacio(crudo)) return '';
    const valido = normalizarCorreo(crudo);
    if (valido) return valido;
    reporte.correosInvalidos++;
    reporte.correcciones.push({ hoja: h, fila, motivo: 'Correo inválido: sale vacío.', tag: '' });
    return '';
  };

  const calles = new Map<string, string>(); // normalizada -> nombre original
  const titulares: string[][] = [];
  const vehiculosFilas: string[][] = [];
  const tagsFilas: string[][] = [];
  const historialFilas: (string | number)[][] = [];
  const titularDe = new Map<string, string>(); // clave de agrupación -> clave externa
  const numerosVistos = new Set<string>();
  const origenTag = new Map<string, HojaOrigen>();
  const placasVistas = new Set<string>();
  const sinPlacasEscritos = new Map<string, number>(); // titular|marca -> vehículos sin placas ya escritos

  const registrarCalle = (nombre: string) => {
    if (nombre && !calles.has(clave(nombre))) calles.set(clave(nombre), nombre);
  };
  const nuevoTitular = (prefijo: 'R' | 'P' | 'E', agrupacion: string, fila: string[]): string => {
    const existente = titularDe.get(`${prefijo}|${agrupacion}`);
    if (existente) return existente;
    const [nombre, telefono] = agrupacion.split('|');
    const clave = claveExterna(prefijo, nombre, telefono);
    // Dos agrupaciones distintas con la misma clave romperían la importación: se aborta.
    const otra = [...titularDe.entries()].find(([k, c]) => c === clave && k !== `${prefijo}|${agrupacion}`);
    if (otra) throw new Error(`Dos titulares distintos darían la misma clave ${clave}: hay que alargar el hash de la clave externa.`);
    titularDe.set(`${prefijo}|${agrupacion}`, clave);
    titulares.push([clave, ...fila]);
    return clave;
  };
  /** Estatus del TAG para la plantilla: los valores que la importación conoce; CORRECTO es OK [P]; cualquier otro texto sale vacío y va a la lista de correcciones. */
  const estatusDe = (h: string, fila: number, crudo: string): string => {
    const e = crudo.trim().toUpperCase();
    if (e === 'CORRECTO') return 'OK';
    if (e === '' || ESTATUS_CONOCIDOS.includes(e)) return e;
    corregir(h, fila, 'El estatus no es OK, AVISAR, MOROSO, SUSPENDER, SACAR ni CANCELAR: sale vacío (el texto es una nota).', '');
    return '';
  };
  /** Puesto del escolar: "docente o personal escolar" es docente [P]; lo que no se reconoce sale vacío y va a la lista de correcciones. */
  const puestoDe = (fila: number, crudo: string): string => {
    const p = clave(crudo);
    if (p === '') return '';
    if (p.startsWith('docente')) return 'docente';
    if (p === 'padre de familia') return p;
    corregir('ESCOLAR 2026', fila, 'El puesto no es padre de familia ni docente: sale vacío.', '');
    return '';
  };
  const separarTags = (celdaTag: string): string[] => {
    if (esMarcadorVacio(celdaTag)) return []; // "N/A" o "S/N" no se parten por la barra
    return celdaTag.split(/[;,/\s]+/).map((x) => x.trim()).filter((x) => x && !esMarcadorVacio(x));
  };
  // Los TAGs de proveedores ganan sobre los de RESIDENTES (2026-11-28): se conocen antes de leer RESIDENTES.
  const tagsDeProveedores = new Set(proveedores.filas.filter(({ v }) => primero(v, 'nombre')).flatMap(({ v }) => separarTags(primero(v, 'tag'))).filter((n) => /^\d{8}$/.test(n)));
  const especiales = new Set(opciones.especiales ?? []);
  const titularesEspeciales = agrupacionesEspeciales(proveedores.filas.filter(({ v }) => primero(v, 'nombre')).map(({ numero, v }) => ({
    numero, agrupacion: claveAgrupacionTitular(primero(v, 'nombre'), primero(v, 'telefono')), tags: separarTags(primero(v, 'tag')).filter((n) => /^\d{8}$/.test(n)),
  })), especiales);
  /** Escribe los TAGs de la celda en `Tags` y devuelve los que entraron. */
  const agregarTags = (nombreHoja: string, numeroFila: number, titular: string, celdaTag: string, pagadoHasta: string | null, estatus: string, vehiculo: string): string[] => {
    const lista = separarTags(celdaTag);
    const entraron: string[] = [];
    if (lista.length === 0) { reporte.filasSinTag++; reporte.correcciones.push({ hoja: nombreHoja, fila: numeroFila, motivo: 'La fila no tiene TAG: el titular se importa sin TAG.', tag: '' }); return entraron; }
    const primer = interpretarVehiculos(vehiculo)[0];
    const placas = primer?.placas ?? '';
    // Un TAG solo en su fila, con un vehículo sin placas, se liga a ese vehículo por su marca o modelo.
    const marcaDelTag = primer && !primer.placas ? primer.marcaModelo : '';
    for (const n of lista) {
      if (!/^\d{8}$/.test(n)) { corregir(nombreHoja, numeroFila, 'El TAG no tiene 8 dígitos y no se convirtió.', n); continue; }
      if (nombreHoja === 'RESIDENTES' && tagsDeProveedores.has(n)) { reporte.tagsRepetidos++; corregir(nombreHoja, numeroFila, 'El TAG también está en proveedores; se queda con el proveedor.', n); continue; }
      if (numerosVistos.has(n)) { reporte.tagsRepetidos++; corregir(nombreHoja, numeroFila, 'El TAG ya apareció en otra fila y se omitió.', n); continue; }
      numerosVistos.add(n);
      origenTag.set(n, nombreHoja === 'RESIDENTES' ? 'residentes' : nombreHoja === 'proveedores' ? 'proveedores' : 'escolares');
      tagsFilas.push([n, titular, lista.length === 1 ? placas : '', pagadoHasta ?? '', estatus, lista.length === 1 ? marcaDelTag : '']);
      reporte.tags++;
      entraron.push(n);
    }
    return entraron;
  };
  /** Celdas de mes de una fila de RESIDENTES para la hoja Historial: entero de 1 a 120 desde marzo 2022; lo demás se corrige. */
  const historialDe = (v: Record<string, Valor>): [string, number][] => {
    const celdas: [string, number][] = [];
    for (const mes of residentes.meses) {
      const lectura = leerCeldaMeses(v[mes]);
      if (lectura === null) continue;
      // Una celda ilegible (incluye decimales y más de MAX_MESES_CELDA) ya va a correcciones desde `mesesDe`: aquí solo se cuenta.
      if ('ilegible' in lectura) { reporte.historial.celdasInvalidas++; continue; }
      const n = lectura.meses;
      if (compararMeses(mes, MES_INICIO_HISTORIAL) < 0) { reporte.historial.anterioresA2022++; continue; }
      celdas.push([mes, n]);
    }
    return celdas;
  };
  const agregarVehiculos = (nombreHoja: string, numeroFila: number, titular: string, celda: string) => {
    const sinPlacasEnFila = new Map<string, number>(); // marca -> vehículos sin placas de esta celda
    for (const v of interpretarVehiculos(celda)) {
      if (!v.placas && v.marcaModelo === '') continue; // sin texto ni placas no hay vehículo
      if (v.placas) {
        const k = `${titular}|${v.placas.toLowerCase().replace(/[^a-z0-9]/g, '')}`;
        if (placasVistas.has(k)) continue;
        placasVistas.add(k);
      } else {
        // Las filas de un titular repiten su vehículo: uno sin placas se cuenta una vez, salvo que la misma celda traiga varios iguales.
        const llave = `${titular}|${normalizarTexto(v.marcaModelo)}`;
        const enFila = (sinPlacasEnFila.get(llave) ?? 0) + 1;
        sinPlacasEnFila.set(llave, enFila);
        if (enFila <= (sinPlacasEscritos.get(llave) ?? 0)) continue;
        sinPlacasEscritos.set(llave, enFila);
      }
      vehiculosFilas.push([titular, v.marcaModelo, v.placas]);
      if (!v.placas) {
        reporte.vehiculosSinPlacas++;
        avisar(nombreHoja, numeroFila, 'Un vehículo no trae placas reconocibles: se cargó con las placas vacías.');
      }
      reporte.vehiculos++;
      if (v.origen === 'marca') reporte.vehiculosConMarca++;
      else if (v.origen === 'inferida') reporte.vehiculosMarcaInferida++;
      else {
        reporte.vehiculosSinIdentificar++;
        avisar(nombreHoja, numeroFila, 'No se identificó la marca de un vehículo: se cargó con el texto original.'); // sin texto ni placas
      }
      if (v.marca !== null && v.modelo === v.marca) reporte.vehiculosModeloIgualMarca++;
    }
  };
  /** Meses pagados por columna (`leerCeldaMeses`), si la fila trae alguna celda con dato, y las celdas ilegibles con su razón. */
  const mesesDe = (h: Hoja, v: Record<string, Valor>) => {
    const pagos: Record<string, number> = {};
    const ilegibles: { mes: string; razon: string }[] = [];
    let conDato = 0;
    for (const m of h.meses) {
      const lectura = leerCeldaMeses(v[m]);
      if (lectura === null) continue;
      conDato++;
      if ('meses' in lectura) pagos[m] = lectura.meses;
      else ilegibles.push({ mes: m, razon: lectura.ilegible });
    }
    return { pagos, ilegibles, conDato };
  };
  /** Avisa y corrige cada celda ilegible (sin su texto) y cuenta los TAGs que entraron como sin pago o con celdas ilegibles. */
  const registrarPagos = (nombreHoja: 'RESIDENTES' | 'proveedores', origen: HojaOrigen, numeroFila: number, celdaTag: string, entraron: string[], lectura: ReturnType<typeof mesesDe>, pagadoHasta: string | null, especial = false) => {
    const tags = (entraron.length > 0 ? entraron : separarTags(celdaTag)).join('/');
    for (const { mes, razon } of lectura.ilegibles) {
      reporte.celdasMesIlegibles++;
      corregir(nombreHoja, numeroFila, `La celda de ${mes} ${razon}: no cuenta para el pagado hasta${nombreHoja === 'RESIDENTES' ? ' ni entra al historial' : ''}.`, tags);
    }
    if (entraron.length === 0) return;
    if (especial) {
      reporte.sinCobro.tags += entraron.length;
      if (lectura.conDato > 0) reporte.sinCobro.tagsConMeses += entraron.length;
    } else if (pagadoHasta === null) contarSinPago(origen, lectura.conDato === 0 ? 'sinMeses' : 'celdasIlegibles', entraron.length);
    else if (lectura.ilegibles.length > 0) reporte.conCeldasIlegibles[origen] += entraron.length;
  };

  // RESIDENTES: una fila por TAG; se agrupan por nombre y teléfono.
  for (const { numero, v } of residentes.filas) {
    const nombre = primero(v, 'nombre');
    if (!nombre) { avisar('RESIDENTES', numero, 'La fila no tiene nombre y se omitió.'); continue; }
    const tel = telefono(primero(v, 'telefono'));
    celularInvalido('RESIDENTES', numero, tel);
    const calle = primero(v, 'calle');
    registrarCalle(calle);
    if (!calle) avisar('RESIDENTES', numero, 'La fila no tiene calle: la importación la marcará como error.');
    const titular = nuevoTitular('R', claveAgrupacionTitular(nombre, primero(v, 'telefono')), [
      'residente', nombre, tel ?? '', correoDe('RESIDENTES', numero, primero(v, 'correo', 'email')), calle, primero(v, 'edificio'), primero(v, 'depto casa', 'depto'), primero(v, 'tenencia'), '', '', '', '', '', '', '', '',
    ]);
    if (Number(texto(v['meses anterior']) || 0) > 0) reporte.filasConMesesAnterior++;
    const lectura = mesesDe(residentes, v);
    const pagadoHasta = pagadoHastaDesdeColumnas(lectura.pagos);
    if (pagadoHasta === null) reporte.filasSinPagos++;
    agregarVehiculos('RESIDENTES', numero, titular, primero(v, 'vehiculo s', 'vehiculos', 'vehiculo'));
    const entraron = agregarTags('RESIDENTES', numero, titular, primero(v, 'tag'), pagadoHasta, estatusDe('RESIDENTES', numero, primero(v, 'estatus')), primero(v, 'vehiculo s', 'vehiculos', 'vehiculo'));
    registrarPagos('RESIDENTES', 'residentes', numero, primero(v, 'tag'), entraron, lectura, pagadoHasta);
    // Spec 015: solo los TAGs que entraron a Tags desde esta fila; los mismos conteos a cada uno.
    const celdas = entraron.length > 0 ? historialDe(v) : [];
    for (const t of entraron) for (const [mes, n] of celdas) historialFilas.push([t, mes, n]);
    if (celdas.length > 0) reporte.historial.tags += entraron.length;
  }
  reporte.historial.filas = historialFilas.length;

  // proveedores: una fila por titular con todos sus TAGs.
  for (const { numero, v } of proveedores.filas) {
    const nombre = primero(v, 'nombre');
    if (!nombre) { avisar('proveedores', numero, 'La fila no tiene nombre y se omitió.'); continue; }
    const tel = telefono(primero(v, 'telefono'));
    celularInvalido('proveedores', numero, tel);
    const calle = primero(v, 'calle fraccionamiento', 'calle');
    registrarCalle(calle);
    const factura = clave(primero(v, 'facturacion'));
    const agrupacion = claveAgrupacionTitular(nombre, primero(v, 'telefono'));
    const especial = titularesEspeciales.has(agrupacion);
    const titular = nuevoTitular('P', agrupacion, [
      especial ? 'personal_especial' : 'proveedor', nombre, tel ?? '', correoDe('proveedores', numero, primero(v, 'email', 'correo')), calle, primero(v, 'edificio'), primero(v, 'depto casa', 'depto'), '', primero(v, 'gap'), factura.startsWith('con') ? 'si' : 'no', '', '', '', '', '', '',
    ]);
    const lectura = mesesDe(proveedores, v);
    const pagadoHasta = pagadoHastaDesdeColumnas(lectura.pagos);
    if (pagadoHasta === null && !especial) reporte.filasSinPagos++;
    agregarVehiculos('proveedores', numero, titular, primero(v, 'vehiculo s', 'vehiculos', 'vehiculo'));
    const entraron = agregarTags('proveedores', numero, titular, primero(v, 'tag'), pagadoHasta, estatusDe('proveedores', numero, primero(v, 'estatus')), primero(v, 'vehiculo s', 'vehiculos', 'vehiculo'));
    registrarPagos('proveedores', 'proveedores', numero, primero(v, 'tag'), entraron, lectura, pagadoHasta, especial);
    if (especial && lectura.conDato > 0) avisar('proveedores', numero, 'Está marcada como personal especial y trae celdas de mes: confirma que no paga servicio.');
  }

  // ESCOLAR 2026: sin columnas de mes.
  for (const { numero, v } of escolares.filas) {
    const nombre = primero(v, 'nombre');
    if (!nombre) { avisar('ESCOLAR 2026', numero, 'La fila no tiene nombre y se omitió.'); continue; }
    const tel = telefono(primero(v, 'telefono'));
    celularInvalido('ESCOLAR 2026', numero, tel);
    const calle = primero(v, 'calle');
    registrarCalle(calle);
    const titular = nuevoTitular('E', claveAgrupacionTitular(nombre, primero(v, 'telefono')), [
      'escolar', nombre, tel ?? '', correoDe('ESCOLAR 2026', numero, primero(v, 'email', 'correo')), calle, primero(v, 'edificio'), primero(v, 'depto casa', 'depto'), '', '', '', primero(v, 'escuela'),
      puestoDe(numero, primero(v, 'puesto')), primero(v, 'alumno'), clave(primero(v, 'nivel')), '', '',
    ]);
    const estatus = estatusDe('ESCOLAR 2026', numero, primero(v, 'status', 'estatus'));
    const activo = estadoAdminDesdeEstatus(estatus) === 'activo';
    const pagadoHasta = activo && opciones.cicloFin ? normalizarMes(opciones.cicloFin) : null;
    if (activo && !opciones.cicloFin) avisar('ESCOLAR 2026', numero, 'No se indicó --ciclo-fin: el TAG queda sin pagado hasta.');
    agregarVehiculos('ESCOLAR 2026', numero, titular, primero(v, 'vehiculo s', 'vehiculos', 'vehiculo'));
    const entraron = agregarTags('ESCOLAR 2026', numero, titular, primero(v, 'tag'), pagadoHasta, estatus, primero(v, 'vehiculo s', 'vehiculos', 'vehiculo'));
    if (pagadoHasta === null) contarSinPago('escolares', activo ? 'escolarSinCicloFin' : 'escolarCancelado', entraron.length);
  }
  reporte.sinCobro.titulares = titularesEspeciales.size;
  reporte.sinCobro.tagsNoEncontrados = [...especiales].filter((n) => !tagsDeProveedores.has(n)).length;
  reporte.cargaPanel = cruzarCargaPanel(hoja('CARGA PANEL VIGENTE'), tagsFilas, origenTag, especiales);
  if (reporte.cargaPanel && 'sinColumnaCardNo' in reporte.cargaPanel) avisar('CARGA PANEL VIGENTE', 0, 'No se encontró la columna Card No.: no hay cruce con la carga del panel.');

  const usadas = new Set<string>();
  const callesFilas = [...calles.values()].sort((a, b) => a.localeCompare(b)).map((n) => [n, claveCorta(n, usadas)]);
  reporte.titulares = titulares.length;
  reporte.calles = callesFilas.length;

  const salida = new ExcelJS.Workbook();
  const datos: Record<string, (string | number)[][]> = { Calles: callesFilas, Titulares: titulares, Vehiculos: vehiculosFilas, Tags: tagsFilas, Historial: historialFilas };
  for (const h of opciones.soloHistorial ? (['Historial'] as const) : HOJAS.filter((x) => x in datos)) { // sin Domicilios: el catálogo se carga aparte (spec 058)
    const ws = salida.addWorksheet(h);
    ws.addRow(PLANTILLA[h].columnas);
    datos[h].forEach((f) => ws.addRow(f));
  }
  return { plantilla: Buffer.from(await salida.xlsx.writeBuffer()), reporte };
}

/**
 * Cruce con CARGA PANEL VIGENTE (lo que hoy está cargado en la pluma): de sus tarjetas, cuántas salen sin pagado hasta y
 * cuántas no salen en la plantilla. Lee la columna Card No. (varias tarjetas por celda, separadas por ;). Solo conteos.
 */
function cruzarCargaPanel(ws: ExcelJS.Worksheet | undefined, tagsFilas: string[][], origenTag: Map<string, HojaOrigen>, especiales: Set<string>): Reporte['cargaPanel'] {
  if (!ws) return null;
  const cruce: CruceCargaPanel = { tarjetas: 0, noLeidas: 0, sinPago: { residentes: 0, proveedores: 0, escolares: 0 }, sinCobro: 0, noConvertidas: 0 };
  let cabecera = 0;
  let columna = 0;
  for (let n = 1; n <= Math.min(20, ws.rowCount) && !cabecera; n++) {
    ws.getRow(n).eachCell({ includeEmpty: false }, (celda, col) => {
      if (!columna && clave(texto(celda.value)) === 'card no') { cabecera = n; columna = col; }
    });
  }
  if (!cabecera) return { sinColumnaCardNo: true };
  const tarjetas = new Set<string>();
  for (let n = cabecera + 1; n <= ws.rowCount; n++) {
    for (const t of texto(ws.getRow(n).getCell(columna).value).split(/[;,/\s]+/).filter(Boolean)) {
      if (/^\d{8}$/.test(t)) tarjetas.add(t);
      else cruce.noLeidas++;
    }
  }
  const pagado = new Map(tagsFilas.map((f) => [f[0], f[3]]));
  cruce.tarjetas = tarjetas.size;
  for (const t of tarjetas) {
    if (!pagado.has(t)) cruce.noConvertidas++;
    else if (especiales.has(t) && origenTag.get(t) === 'proveedores') cruce.sinCobro++;
    else if (pagado.get(t) === '') cruce.sinPago[origenTag.get(t) as HojaOrigen]++;
  }
  return cruce;
}

/**
 * Titulares de `proveedores` (clave de agrupación) que `--especiales` marca como personal especial. El tipo es del titular, así que
 * deben venir todos sus TAGs: con solo una parte no se sabe si falta un TAG en la lista o sobra uno, y se aborta.
 */
function agrupacionesEspeciales(filas: { numero: number; agrupacion: string; tags: string[] }[], especiales: Set<string>): Set<string> {
  const marcadas = new Set(filas.filter((f) => f.tags.some((t) => especiales.has(t))).map((f) => f.agrupacion));
  const parciales = filas.filter((f) => marcadas.has(f.agrupacion) && f.tags.some((t) => !especiales.has(t))).map((f) => f.numero);
  if (parciales.length > 0) throw new Error(`--especiales no trae todos los TAGs del titular en proveedores, fila ${parciales.join(', ')}: agrega los que faltan o quita los que sobran.`);
  return marcadas;
}

/** Los TAGs del archivo de `--especiales`: 8 dígitos, separados por espacios, comas, punto y coma o renglones. */
export function leerEspeciales(contenido: string): string[] {
  const tags = contenido.replace(/^\uFEFF/, '').split(/[\s,;]+/).filter(Boolean);
  const malos = tags.filter((t) => !/^\d{8}$/.test(t)).length;
  if (malos > 0) throw new Error(`--especiales: ${malos} valores no son un TAG de 8 dígitos.`);
  if (tags.length === 0) throw new Error('--especiales: el archivo no trae TAGs.');
  return tags;
}

/** CSV con hoja, fila, motivo y TAG de lo que Aron debe corregir (sin nombres ni celulares). */
export function csvCorrecciones(lista: Correccion[]): string {
  const celda = (x: string | number) => (typeof x === 'number' ? String(x) : `"${x.replace(/"/g, '""')}"`);
  return ['hoja,fila,motivo,tag', ...lista.map((c) => [c.hoja, c.fila, c.motivo, c.tag].map(celda).join(','))].join('\r\n') + '\r\n';
}

async function main(): Promise<void> {
  const [entrada, salida, ...resto] = process.argv.slice(2);
  if (!entrada || !salida) {
    console.error('Uso: npx ts-node scripts/convertir-inovaccess.ts <entrada.xlsx> <plantilla-keyloop.xlsx> [--ciclo-fin AAAA-MM] [--ultimo-mes AAAA-MM] [--lista-correcciones <archivo.csv>] [--especiales <tags.txt>] [--solo-historial]');
    process.exit(1);
  }
  const i = resto.indexOf('--ciclo-fin');
  const u = resto.indexOf('--ultimo-mes');
  const k = resto.indexOf('--especiales');
  if (k >= 0 && !resto[k + 1]) throw new Error('--especiales necesita el archivo con los TAGs.');
  const especiales = k >= 0 ? leerEspeciales(readFileSync(resto[k + 1], 'utf8')) : undefined;
  const { plantilla, reporte } = await convertir(readFileSync(entrada), { especiales, cicloFin: i >= 0 ? resto[i + 1] : undefined, ultimoMes: u >= 0 ? resto[u + 1] : undefined, soloHistorial: resto.includes('--solo-historial') });
  writeFileSync(salida, plantilla);
  const j = resto.indexOf('--lista-correcciones');
  if (j >= 0 && resto[j + 1]) writeFileSync(resto[j + 1], csvCorrecciones(reporte.correcciones));
  const { advertencias, correcciones, sinPago, sinCobro, conCeldasIlegibles, cargaPanel, ...cuentas } = reporte;
  console.log(`${correcciones.length} correcciones para Aron${j >= 0 ? ` (en ${resto[j + 1]})` : ' (usa --lista-correcciones <archivo.csv> para guardarlas)'}.`);
  console.log(JSON.stringify(cuentas, null, 2));
  // Reporte obligatorio antes de importar: un TAG sin pagado hasta queda fuera de la carga a la pluma.
  console.log('TAGs con pagado hasta vacío, por hoja y motivo:');
  for (const [h, motivos] of Object.entries(sinPago)) console.log(`  ${h}: ${JSON.stringify(motivos)}`);
  console.log(`Personal especial, sin cobro si su precio en la privada es $0 (no son sin pago): ${JSON.stringify(sinCobro)}`);
  if (sinCobro.tagsNoEncontrados > 0) console.log(`AVISO: ${sinCobro.tagsNoEncontrados} TAGs de --especiales no están en proveedores: revisa la lista.`);
  console.log(`TAGs con pagado hasta pero con alguna celda de mes ilegible: ${JSON.stringify(conCeldasIlegibles)}`);
  if (!cargaPanel) console.log('El libro no trae CARGA PANEL VIGENTE: sin cruce.');
  else if ('sinColumnaCardNo' in cargaPanel) console.log('AVISO: CARGA PANEL VIGENTE no tiene la columna Card No.: sin cruce.');
  else console.log(`Cruce con CARGA PANEL VIGENTE: ${JSON.stringify(cargaPanel)}`);
  console.log(`${advertencias.length} advertencias (se muestran las primeras 20):`);
  for (const a of advertencias.slice(0, 20)) console.log(`  ${a.hoja} fila ${a.fila}: ${a.motivo}`);
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
