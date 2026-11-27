/**
 * Convierte el Excel de INOVACCESS (hojas RESIDENTES, proveedores y ESCOLAR 2026) a la plantilla de importación de Keyloop.
 *
 * Se corre FUERA de la app y fuera del repo, sobre la copia descifrada del Excel real (E-4): el archivo real y la
 * plantilla resultante no se versionan. En el repo solo se prueba con `test/fixtures/inovaccess-ficticio.xlsx`.
 *
 *   npx ts-node scripts/convertir-inovaccess.ts <entrada.xlsx> <plantilla-keyloop.xlsx> [--ciclo-fin AAAA-MM] [--ultimo-mes AAAA-MM] [--lista-correcciones <archivo.csv>]
 *
 * Reglas [E-inf; las valida Aron en la vista previa de la importación]:
 * - `RESIDENTES` y `proveedores`: pagado hasta = primer mes con pago + MESES − 1; sin pagos queda vacío (SIN PAGO).
 * - `MESES ANTERIOR` no se suma; solo se cuenta en el reporte.
 * - `ESCOLAR 2026`: pagado hasta = fin del ciclo (`--ciclo-fin`) si el STATUS no es SACAR ni CANCELAR. TODO: Verify con Aron.
 * - Las filas de `RESIDENTES` (una por TAG) se agrupan en un titular por nombre y teléfono normalizados.
 * - REVISIÓN y DIF MESES se ignoran. El ESTATUS pasa tal cual (SACAR y CANCELAR fijan el estado administrativo al importar).
 * - `Vehiculo(s)`: varios separados por ; o /. Las placas se detectan por el patrón de placa mexicana y van aparte, en mayúsculas.
 *   La marca se identifica con un catálogo (alias y errores típicos, sin mayúsculas ni acentos; ver `vehiculos-mx.ts`); si no viene
 *   marca pero sí un modelo conocido, se infiere la marca; si no viene modelo, el modelo queda igual a la marca. Lo que no se
 *   reconoce queda como SIN IDENTIFICAR (la columna `marca_modelo` es obligatoria) y se reporta como advertencia. [H: Edgardo]
 *   Placa = última palabra alfanumérica de 4 a 8 caracteres con dígito que no sea año ni modelo con número; sin placa, el vehículo
 *   se carga con placas "SIN PLACAS" (un solo vehículo así por titular, porque la importación identifica por titular y placas).
 * - Encabezados de mes: AAAA-MM o el nombre del mes sin año (MARZO, ABRIL..., SEPT/SETIEMBRE; sin distinguir mayúsculas ni acentos). Sin año, el
 *   año sale de la secuencia (suma uno cuando el mes retrocede) anclada con `--ultimo-mes AAAA-MM` (mes de la última columna, obligatorio en ese
 *   caso). Las columnas deben ser consecutivas; si no, el script aborta. El reporte trae el rango detectado por hoja.
 * - `--lista-correcciones`: CSV (hoja, fila, motivo, tag) solo con lo que Aron debe corregir: TAG sin 8 dígitos o repetido, fila sin TAG y
 *   celular inválido. Sin nombres ni celulares.
 * - TODO: Verify: `RESIDENTES` no trae tenencia ni nivel escolar; se usa una columna TENENCIA / NIVEL si existe y, si no, `propietario`
 *   y vacío (el nivel vacío hará que la importación marque el error de esa fila).
 */
import ExcelJS from 'exceljs';
import { readFileSync, writeFileSync } from 'node:fs';
import { normalizarMes, sumarMeses } from '../src/core/meses';
import { claveAgrupacionTitular, estadoAdminDesdeEstatus, pagadoHastaDesdeColumnas } from '../src/core/precalculo-inovaccess';
import { normalizarTexto } from '../src/core/unidad';
import { HOJAS, PLANTILLA } from '../src/modulos/importacion/plantilla';
import { interpretarVehiculos } from './vehiculos-mx';

export const SIN_PLACAS = 'SIN PLACAS';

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
  /** De los vehículos: marca no reconocida (quedan como SIN IDENTIFICAR, con advertencia). */
  vehiculosSinIdentificar: number;
  /** De los vehículos: sin placas reconocibles; se cargan con placas "SIN PLACAS". */
  vehiculosSinPlacas: number;
  calles: number;
  filasSinTag: number;
  tagsRepetidos: number;
  telefonosInvalidos: number;
  filasConMesesAnterior: number;
  /** Rango de meses detectado en los encabezados de cada hoja. */
  mesesDetectados: { residentes: RangoMeses; proveedores: RangoMeses; escolares: RangoMeses };
  filasSinPagos: number;
  advertencias: Advertencia[];
  correcciones: Correccion[];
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

function telefono(x: string): string | null {
  let d = x.replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('52')) d = d.slice(2);
  return d.length === 10 ? d : null;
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
    titulares: 0, tags: 0, vehiculos: 0, vehiculosConMarca: 0, vehiculosMarcaInferida: 0, vehiculosModeloIgualMarca: 0, vehiculosSinIdentificar: 0, vehiculosSinPlacas: 0, calles: 0, filasSinTag: 0, tagsRepetidos: 0, telefonosInvalidos: 0, filasConMesesAnterior: 0, mesesDetectados: { residentes: rango(residentes), proveedores: rango(proveedores), escolares: rango(escolares) }, filasSinPagos: 0, advertencias: [], correcciones: [],
  };
  const avisar = (h: string, fila: number, motivo: string) => reporte.advertencias.push({ hoja: h, fila, motivo });
  const corregir = (h: string, fila: number, motivo: string, tag = '') => {
    reporte.correcciones.push({ hoja: h, fila, motivo, tag });
    avisar(h, fila, tag ? `${motivo} (TAG ${tag})` : motivo);
  };
  const celularInvalido = (h: string, fila: number, tel: string | null) => {
    if (tel) return;
    reporte.telefonosInvalidos++;
    reporte.correcciones.push({ hoja: h, fila, motivo: 'Celular vacío o inválido (no tiene 10 dígitos).', tag: '' });
  };

  const calles = new Map<string, string>(); // normalizada -> nombre original
  const titulares: string[][] = [];
  const vehiculosFilas: string[][] = [];
  const tagsFilas: string[][] = [];
  const titularDe = new Map<string, string>(); // clave de agrupación -> clave externa
  const numerosVistos = new Set<string>();
  const placasVistas = new Set<string>();
  const contadores = { R: 0, P: 0, E: 0 };

  const registrarCalle = (nombre: string) => {
    if (nombre && !calles.has(clave(nombre))) calles.set(clave(nombre), nombre);
  };
  const nuevoTitular = (prefijo: 'R' | 'P' | 'E', agrupacion: string, fila: string[]): string => {
    const existente = titularDe.get(`${prefijo}|${agrupacion}`);
    if (existente) return existente;
    const claveExterna = `${prefijo}-${String(++contadores[prefijo]).padStart(4, '0')}`;
    titularDe.set(`${prefijo}|${agrupacion}`, claveExterna);
    titulares.push([claveExterna, ...fila]);
    return claveExterna;
  };
  const agregarTags = (nombreHoja: string, numeroFila: number, titular: string, celdaTag: string, pagadoHasta: string | null, estatus: string, vehiculo: string) => {
    const lista = celdaTag.split(/[;,/\s]+/).map((x) => x.trim()).filter(Boolean);
    if (lista.length === 0) { reporte.filasSinTag++; reporte.correcciones.push({ hoja: nombreHoja, fila: numeroFila, motivo: 'La fila no tiene TAG.', tag: '' }); return; }
    const primeraPlaca = interpretarVehiculos(vehiculo)[0];
    const placas = primeraPlaca ? primeraPlaca.placas || SIN_PLACAS : '';
    for (const n of lista) {
      if (!/^\d{8}$/.test(n)) { corregir(nombreHoja, numeroFila, 'El TAG no tiene 8 dígitos y no se convirtió.', n); continue; }
      if (numerosVistos.has(n)) { reporte.tagsRepetidos++; corregir(nombreHoja, numeroFila, 'El TAG ya apareció en otra fila y se omitió.', n); continue; }
      numerosVistos.add(n);
      tagsFilas.push([n, titular, lista.length === 1 ? placas : '', pagadoHasta ?? '', estatus]);
      reporte.tags++;
    }
  };
  const agregarVehiculos = (nombreHoja: string, numeroFila: number, titular: string, celda: string) => {
    for (const v of interpretarVehiculos(celda)) {
      const placas = v.placas || SIN_PLACAS;
      const k = `${titular}|${placas.toLowerCase().replace(/[^a-z0-9]/g, '')}`;
      if (placasVistas.has(k)) {
        // La importación identifica el vehículo por titular y placas: un segundo vehículo sin placas del mismo titular se fusionaría con el primero.
        if (!v.placas) avisar(nombreHoja, numeroFila, `El titular ya tiene un vehículo sin placas: "${v.texto}" no se convirtió.`);
        continue;
      }
      placasVistas.add(k);
      vehiculosFilas.push([titular, v.marcaModelo, placas]);
      if (!v.placas) {
        reporte.vehiculosSinPlacas++;
        avisar(nombreHoja, numeroFila, `El vehículo "${v.texto}" no trae placas reconocibles: se cargó con placas "${SIN_PLACAS}".`);
      }
      reporte.vehiculos++;
      if (v.origen === 'marca') reporte.vehiculosConMarca++;
      else if (v.origen === 'inferida') reporte.vehiculosMarcaInferida++;
      else {
        reporte.vehiculosSinIdentificar++;
        avisar(nombreHoja, numeroFila, `No se identificó la marca del vehículo "${v.texto}" (placas ${placas}): quedó como SIN IDENTIFICAR.`);
      }
      if (v.marca !== null && v.modelo === v.marca) reporte.vehiculosModeloIgualMarca++;
    }
  };
  const mesesDe = (h: Hoja, v: Record<string, Valor>): Record<string, number> =>
    Object.fromEntries(h.meses.map((m) => [m, Number(texto(v[m]) || 0)]).filter(([, n]) => Number.isFinite(n) && (n as number) > 0));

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
      'residente', nombre, tel ?? '', primero(v, 'correo', 'email'), calle, primero(v, 'edificio'), primero(v, 'depto casa', 'depto'), primero(v, 'tenencia') || 'propietario', '', '', '', '', '', '', '', '',
    ]);
    if (Number(texto(v['meses anterior']) || 0) > 0) reporte.filasConMesesAnterior++;
    const pagos = mesesDe(residentes, v);
    const pagadoHasta = pagadoHastaDesdeColumnas(pagos);
    if (pagadoHasta === null) reporte.filasSinPagos++;
    agregarVehiculos('RESIDENTES', numero, titular, primero(v, 'vehiculo s', 'vehiculos', 'vehiculo'));
    agregarTags('RESIDENTES', numero, titular, primero(v, 'tag'), pagadoHasta, primero(v, 'estatus').toUpperCase(), primero(v, 'vehiculo s', 'vehiculos', 'vehiculo'));
  }

  // proveedores: una fila por titular con todos sus TAGs.
  for (const { numero, v } of proveedores.filas) {
    const nombre = primero(v, 'nombre');
    if (!nombre) { avisar('proveedores', numero, 'La fila no tiene nombre y se omitió.'); continue; }
    const tel = telefono(primero(v, 'telefono'));
    celularInvalido('proveedores', numero, tel);
    const calle = primero(v, 'calle fraccionamiento', 'calle');
    registrarCalle(calle);
    const factura = clave(primero(v, 'facturacion'));
    const titular = nuevoTitular('P', claveAgrupacionTitular(nombre, primero(v, 'telefono')), [
      'proveedor', nombre, tel ?? '', primero(v, 'email', 'correo'), calle, primero(v, 'edificio'), primero(v, 'depto casa', 'depto'), '', primero(v, 'gap'), factura.startsWith('con') ? 'si' : 'no', '', '', '', '', '', '',
    ]);
    const pagadoHasta = pagadoHastaDesdeColumnas(mesesDe(proveedores, v));
    if (pagadoHasta === null) reporte.filasSinPagos++;
    agregarVehiculos('proveedores', numero, titular, primero(v, 'vehiculo s', 'vehiculos', 'vehiculo'));
    agregarTags('proveedores', numero, titular, primero(v, 'tag'), pagadoHasta, primero(v, 'estatus').toUpperCase(), primero(v, 'vehiculo s', 'vehiculos', 'vehiculo'));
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
      'escolar', nombre, tel ?? '', primero(v, 'email', 'correo'), calle, primero(v, 'edificio'), primero(v, 'depto casa', 'depto'), '', '', '', primero(v, 'escuela'),
      clave(primero(v, 'puesto')), primero(v, 'alumno'), clave(primero(v, 'nivel')), '', '',
    ]);
    const estatus = (primero(v, 'status', 'estatus') || '').toUpperCase();
    const activo = estadoAdminDesdeEstatus(estatus) === 'activo';
    const pagadoHasta = activo && opciones.cicloFin ? normalizarMes(opciones.cicloFin) : null;
    if (activo && !opciones.cicloFin) avisar('ESCOLAR 2026', numero, 'No se indicó --ciclo-fin: el TAG queda sin pagado hasta.');
    agregarVehiculos('ESCOLAR 2026', numero, titular, primero(v, 'vehiculo s', 'vehiculos', 'vehiculo'));
    agregarTags('ESCOLAR 2026', numero, titular, primero(v, 'tag'), pagadoHasta, estatus, primero(v, 'vehiculo s', 'vehiculos', 'vehiculo'));
  }

  const usadas = new Set<string>();
  const callesFilas = [...calles.values()].sort((a, b) => a.localeCompare(b)).map((n) => [n, claveCorta(n, usadas)]);
  reporte.titulares = titulares.length;
  reporte.calles = callesFilas.length;

  const salida = new ExcelJS.Workbook();
  const datos: Record<string, string[][]> = { Calles: callesFilas, Titulares: titulares, Vehiculos: vehiculosFilas, Tags: tagsFilas };
  for (const h of HOJAS) {
    const ws = salida.addWorksheet(h);
    ws.addRow(PLANTILLA[h].columnas);
    datos[h].forEach((f) => ws.addRow(f));
  }
  return { plantilla: Buffer.from(await salida.xlsx.writeBuffer()), reporte };
}

/** CSV con hoja, fila, motivo y TAG de lo que Aron debe corregir (sin nombres ni celulares). */
export function csvCorrecciones(lista: Correccion[]): string {
  const celda = (x: string | number) => (typeof x === 'number' ? String(x) : `"${x.replace(/"/g, '""')}"`);
  return ['hoja,fila,motivo,tag', ...lista.map((c) => [c.hoja, c.fila, c.motivo, c.tag].map(celda).join(','))].join('\r\n') + '\r\n';
}

async function main(): Promise<void> {
  const [entrada, salida, ...resto] = process.argv.slice(2);
  if (!entrada || !salida) {
    console.error('Uso: npx ts-node scripts/convertir-inovaccess.ts <entrada.xlsx> <plantilla-keyloop.xlsx> [--ciclo-fin AAAA-MM] [--ultimo-mes AAAA-MM] [--lista-correcciones <archivo.csv>]');
    process.exit(1);
  }
  const i = resto.indexOf('--ciclo-fin');
  const u = resto.indexOf('--ultimo-mes');
  const { plantilla, reporte } = await convertir(readFileSync(entrada), { cicloFin: i >= 0 ? resto[i + 1] : undefined, ultimoMes: u >= 0 ? resto[u + 1] : undefined });
  writeFileSync(salida, plantilla);
  const j = resto.indexOf('--lista-correcciones');
  if (j >= 0 && resto[j + 1]) writeFileSync(resto[j + 1], csvCorrecciones(reporte.correcciones));
  const { advertencias, correcciones, ...cuentas } = reporte;
  console.log(`${correcciones.length} correcciones para Aron${j >= 0 ? ` (en ${resto[j + 1]})` : ' (usa --lista-correcciones <archivo.csv> para guardarlas)'}.`);
  console.log(JSON.stringify(cuentas, null, 2));
  console.log(`${advertencias.length} advertencias (se muestran las primeras 20):`);
  for (const a of advertencias.slice(0, 20)) console.log(`  ${a.hoja} fila ${a.fila}: ${a.motivo}`);
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
