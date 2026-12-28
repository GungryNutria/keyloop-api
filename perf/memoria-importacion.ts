/**
 * Memoria y tiempo de una importación completa por HTTP (entrar, vista previa y confirmar) con un libro SINTÉTICO del tamaño del que
 * tumbó la API con 384 MB: Calles 22, Titulares 3,491, Vehiculos 7,167, Tags 6,364 e Historial 145,232 filas. La API corre aparte, con
 * el límite de memoria que se quiera probar y el escenario ficticio F1 (`dist/sembrar-f1.js`). Lo usa `.github/workflows/memoria.yml`.
 *
 *   npx ts-node --transpile-only perf/memoria-importacion.ts --generar perf/importacion.xlsx [--catalogo 1] [--historial 1]
 *   BASE=http://localhost:3100 npx ts-node --transpile-only perf/memoria-importacion.ts --flujo perf/importacion.xlsx [perf/segunda.xlsx]
 *
 * Con `--cambiado`, el libro trae a las mismas personas con otro nombre y otra casa: importado después del primero, le cambia los datos a todas
 * (spec 046). Con `--otros`, los mismos TAGs son de otras personas: todos cambian de ficha (spec 047). `--flujo` importa los archivos uno tras otro en la misma API y sale con 1 si algún paso no responde lo esperado (p. ej. la API murió por memoria). El xlsx no se versiona.
 */
import ExcelJS from 'exceljs';
import { readFileSync, writeFileSync } from 'node:fs';
import { Hoja, PLANTILLA } from '../src/modulos/importacion/plantilla';
import { celdasVolumen, tagsVolumen } from './historial-volumen';

const BASE = process.env.BASE ?? 'http://localhost:3100';
const ORIGEN = process.env.ORIGEN ?? 'http://localhost:5173';
const V = '/api/v1';

/** El libro completo; `catalogo` multiplica las filas de Titulares, Vehiculos y Tags, e `historial` las de Historial. */
export async function libroCompleto(catalogo = 1, factorHistorial = 1, cambiado = false, otros = false): Promise<{ archivo: Buffer; celdas: number; tags: number }> {
  const [titulares, vehiculos, tags, historial] = [3491 * catalogo, 7167 * catalogo, 6364 * catalogo, 145_232 * factorHistorial].map(Math.round);
  const libro = new ExcelJS.Workbook();
  const hoja = (nombre: Hoja, n: number, fila: (i: number) => unknown[]) => {
    const ws = libro.addWorksheet(nombre);
    ws.addRow(PLANTILLA[nombre].columnas);
    ws.getRow(1).font = { bold: true };
    for (let i = 0; i < n; i++) ws.addRow(fila(i));
  };
  const numeros = tagsVolumen(tags);
  const celdas = celdasVolumen(numeros).slice(0, historial);
  if (celdas.length < historial) throw new Error(`Solo salieron ${celdas.length} celdas de historial`);
  const clave = (i: number) => `${otros ? 'O' : 'R'}-${i}`;
  hoja('Calles', 22, (i) => [`Calle Sintetica ${i + 1}`, `S${i + 1}`]);
  hoja('Titulares', titulares, (i) => [clave(i), 'residente', otros ? `Persona Distinta X${i}` : `Titular ${cambiado ? 'Cambiado' : 'Sintetico'} ${i}`, String((otros ? 8720000000 : 8710000000) + i), '', `Calle Sintetica ${1 + (i % 22)}`, '', String(1 + i + (otros ? 2 * titulares : cambiado ? titulares : 0)), 'propietario', '', '', '', '', '', '', '', '']);
  hoja('Vehiculos', vehiculos, (i) => [clave(i % titulares), `Auto ${i % 40}`, `SIN-${i}`]);
  hoja('Tags', tags, (i) => [numeros[i], clave(i % titulares), `SIN-${i}`, `2026-${String(1 + (i % 12)).padStart(2, '0')}`, 'OK', '']);
  hoja('Historial', celdas.length, (i) => celdas[i]);
  return { archivo: Buffer.from(await libro.xlsx.writeBuffer()), celdas: celdas.length, tags };
}

async function flujo(archivo: Buffer): Promise<void> {
  const json = { 'content-type': 'application/json', origin: ORIGEN };
  const exigir = async (paso: string, r: Response, estado: number) => {
    if (r.status !== estado) throw new Error(`${paso}: ${r.status} ${(await r.text()).slice(0, 300)}`);
    return r;
  };
  const entrada = await exigir('entrar', await fetch(`${BASE}${V}/sesion`, { method: 'POST', headers: json, body: JSON.stringify({ usuario: 'admin.demo', contrasena: 'demo-f1-no-real' }) }), 200);
  const cookie = (entrada.headers.get('set-cookie') as string).split(';')[0];
  const { privadas } = (await entrada.json()) as { privadas: { id: string }[] };
  await exigir('elegir privada', await fetch(`${BASE}${V}/sesion/privada`, { method: 'PUT', headers: { ...json, cookie }, body: JSON.stringify({ privadaId: privadas[0].id }) }), 200);

  const cuerpo = new FormData();
  cuerpo.append('archivo', new Blob([new Uint8Array(archivo)]), 'sintetico.xlsx');
  const t0 = performance.now();
  const previa = (await (await exigir('vista previa', await fetch(`${BASE}${V}/importaciones`, { method: 'POST', headers: { origin: ORIGEN, cookie }, body: cuerpo }), 201)).json()) as { id: string; conteos: { conError: number }; historial: { nuevas: number }; titularesQueCambian?: { total: number }; tagsQueCambianDePersona?: { total: number } };
  const t1 = performance.now();
  if (previa.conteos.conError > 0) throw new Error(`La vista previa trae ${previa.conteos.conError} filas con error`);
  await exigir('confirmar', await fetch(`${BASE}${V}/importaciones/${previa.id}/confirmar`, { method: 'POST', headers: { origin: ORIGEN, cookie } }), 200);
  const t2 = performance.now();
  await exigir('salud', await fetch(`${BASE}/api/health`), 200);
  console.log(JSON.stringify({ vistaPreviaSegundos: Number(((t1 - t0) / 1000).toFixed(1)), confirmarSegundos: Number(((t2 - t1) / 1000).toFixed(1)), celdasNuevas: previa.historial.nuevas, personasQueCambian: previa.titularesQueCambian?.total ?? 0, tagsQueCambianDePersona: previa.tagsQueCambianDePersona?.total ?? 0 }));
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const opcion = (n: string) => (args.indexOf(n) >= 0 ? args[args.indexOf(n) + 1] : undefined);
  const generar = opcion('--generar');
  if (generar) {
    const { archivo, celdas, tags } = await libroCompleto(Number(opcion('--catalogo') ?? 1), Number(opcion('--historial') ?? 1), args.includes('--cambiado'), args.includes('--otros'));
    writeFileSync(generar, archivo);
    console.log(`${tags} TAGs y ${celdas} filas de historial en ${generar} (${(archivo.length / 1048576).toFixed(1)} MB)`);
    return;
  }
  const subir = opcion('--flujo');
  if (!subir) throw new Error('Uso: --generar <archivo.xlsx> [--catalogo N] [--historial N] [--cambiado | --otros] | --flujo <archivo.xlsx> [segundo.xlsx]');
  for (const archivo of args.slice(args.indexOf('--flujo') + 1)) await flujo(readFileSync(archivo));
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
