/**
 * Spec 015, AC-11: hoja Historial sintética de volumen (~6,000 TAGs × 46 meses dispersos ≈ 150k celdas, como R9) y medición
 * local SIN base: lectura del xlsx (`leerArchivo`, ExcelJS) y validación/plan del núcleo, con tiempo, heap y RSS. La parte con
 * Postgres (vista previa ≤ 20 s, confirmación ≤ 30 s, sin 40P01) la mide `test/importacion-historial-volumen.e2e-spec.ts` en CI.
 * Nada sale del Excel real: TAGs 8xxxxxxx y patrones generados con un LCG determinista.
 *
 *   npx ts-node --transpile-only perf/historial-volumen.ts --generar perf/historial-volumen.xlsx [--tags 6000]
 *   node --expose-gc -r ts-node/register/transpile-only perf/historial-volumen.ts --medir perf/historial-volumen.xlsx
 *
 * Se mide en un proceso aparte del que genera (ExcelJS al escribir infla el RSS). El xlsx no se versiona.
 */
import ExcelJS from 'exceljs';
import { readFileSync, writeFileSync } from 'node:fs';
import { planearHistorial, validarHistorial } from '../src/core/historial-pagos';
import { Mes, rangoMeses } from '../src/core/meses';
import { leerArchivo } from '../src/modulos/importacion/plantilla';

export const MESES_VOLUMEN: Mes[] = rangoMeses('2022-03', 46);

/** Números de TAG sintéticos (8xxxxxxx). */
export const tagsVolumen = (n: number): string[] => Array.from({ length: n }, (_, i) => String(80000000 + i));

/** Celdas dispersas por TAG: arranque al azar; 90 % mensual, 5 % trimestral (3) y 5 % anual (12); a veces se atrasa un mes. */
export function celdasVolumen(tags: readonly string[], meses: readonly Mes[] = MESES_VOLUMEN): [string, Mes, number][] {
  let x = 20151215;
  const azar = () => (x = (x * 1103515245 + 12345) % 2147483648) / 2147483648;
  const celdas: [string, Mes, number][] = [];
  for (const tag of tags) {
    for (let k = Math.floor(azar() * 4); k < meses.length;) {
      const a = azar();
      const n = a < 0.9 ? 1 : a < 0.95 ? 3 : 12;
      celdas.push([tag, meses[k], n]);
      k += n + (azar() < 0.05 ? 1 : 0);
    }
  }
  return celdas;
}

export async function libroHistorial(celdas: readonly [string, Mes, number][]): Promise<Buffer> {
  const libro = new ExcelJS.Workbook();
  const ws = libro.addWorksheet('Historial');
  ws.addRow(['tag', 'mes', 'meses_pagados']);
  for (const c of celdas) ws.addRow(c);
  return Buffer.from(await libro.xlsx.writeBuffer());
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const opcion = (n: string) => (args.indexOf(n) >= 0 ? args[args.indexOf(n) + 1] : undefined);
  const mb = (b: number) => `${(b / 1048576).toFixed(0)} MB`;
  const generar = opcion('--generar');
  if (generar) {
    const celdas = celdasVolumen(tagsVolumen(Number(opcion('--tags') ?? 6000)));
    const archivo = await libroHistorial(celdas);
    writeFileSync(generar, archivo);
    console.log(`${celdas.length} celdas en ${generar} (${mb(archivo.length)})`);
    return;
  }
  const medir = opcion('--medir');
  if (!medir) throw new Error('Uso: --generar <archivo.xlsx> [--tags N] | --medir <archivo.xlsx>');
  const archivo = readFileSync(medir);
  global.gc?.();
  const base = process.memoryUsage().rss;
  let pico = base;
  const reloj = setInterval(() => (pico = Math.max(pico, process.memoryUsage().rss)), 20);
  const t0 = performance.now();
  const filas = await leerArchivo(archivo, 'historial.xlsx');
  const t1 = performance.now();
  const existentes = new Set(filas.map((f) => f.v.tag));
  const v = validarHistorial(filas.map((f) => ({ fila: f.fila, tag: f.v.tag, mes: f.v.mes, meses: f.v.meses_pagados })), (n) => existentes.has(n));
  const vacio = new Map<Mes, number>();
  const { plan, conteos } = planearHistorial(v.celdas, null, () => vacio);
  const t2 = performance.now();
  const planJson = JSON.stringify(plan).length;
  clearInterval(reloj);
  pico = Math.max(pico, process.memoryUsage().rss);
  console.log(JSON.stringify({
    xlsx: mb(archivo.length), filasLeidas: filas.length, leerArchivoMs: Math.round(t1 - t0), validarYPlanMs: Math.round(t2 - t1),
    planJson: mb(planJson), nuevas: conteos.nuevas, rssBase: mb(base), rssPico: mb(pico), heapUsado: mb(process.memoryUsage().heapUsed),
  }, null, 2));
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
