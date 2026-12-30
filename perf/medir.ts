/**
 * Medición de AC-31 y RNF-6 contra una API que ya corre (con el volumen de `scripts/generar-volumen.ts`):
 * 200 búsquedas, 200 fichas, 300 listas de titulares (spec 056) y 200 tickets (uno tras otro, como un cajero), 3 cajeros cobrando a la vez, como `super.volumen`
 * (spec 012, D-6) el reporte de cierre, su PDF y el corte del día de `FECHA_REPORTE` (por omisión 2026-11-30, con tickets y gastos)
 * y, como `admin.volumen` (spec 014, D-18/AC-14), la proyección de ingresos y su PDF (cada corrida guarda sus 3 filas en el histórico).
 *   BASE=http://localhost:3100 ORIGEN=http://localhost:5173 MUESTRA=perf/muestra.json npx ts-node --transpile-only perf/medir.ts
 * Imprime una tabla con los percentiles; sale con código 1 si algún percentil 95 rebasa su meta.
 */
import { readFileSync } from 'node:fs';

const BASE = process.env.BASE ?? 'http://localhost:3100';
const ORIGEN = process.env.ORIGEN ?? 'http://localhost:5173';
const MUESTRA = JSON.parse(readFileSync(process.env.MUESTRA ?? 'perf/muestra.json', 'utf8')) as { titulares: string[]; tags: { id: string; numero: string; titular_id: string }[] };
const PASSWORD = 'demo-volumen-no-real';
const V = '/api/v1';
const FECHA_REPORTE = process.env.FECHA_REPORTE ?? '2026-11-30';

async function entrar(usuario: string): Promise<string> {
  const r = await fetch(`${BASE}${V}/sesion`, { method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGEN }, body: JSON.stringify({ usuario, contrasena: PASSWORD }) });
  if (r.status !== 200) throw new Error(`No se pudo entrar como ${usuario}: ${r.status}`);
  return (r.headers.get('set-cookie') as string).split(';')[0];
}

async function medir(n: number, f: (i: number) => Promise<Response>, esperado = 200): Promise<number[]> {
  const ms: number[] = [];
  for (let i = 0; i < n; i++) {
    const t0 = process.hrtime.bigint();
    const r = await f(i);
    await r.arrayBuffer();
    ms.push(Number(process.hrtime.bigint() - t0) / 1e6);
    if (r.status !== esperado && r.status !== 201) throw new Error(`Respuesta ${r.status} en la repetición ${i}`);
  }
  return ms;
}

const p = (ms: number[], q: number): number => [...ms].sort((a, b) => a - b)[Math.min(ms.length - 1, Math.ceil(ms.length * q) - 1)];
const redondea = (x: number): string => x.toFixed(1);

async function main(): Promise<void> {
  const cookie = await entrar('caja.volumen');
  const get = (u: string) => fetch(`${BASE}${V}${u}`, { headers: { cookie, origin: ORIGEN } });
  const nombres = ['ana ejemplo', 'luis prueba norte', 'maria', 'ficticio', 'sofia demo', 'diego inventado', 'carla sur', 'marco aleatorio'];
  const consultas = (i: number): string => {
    const t = MUESTRA.tags[i % MUESTRA.tags.length];
    return [t.numero, t.numero.slice(-4), nombres[i % nombres.length], `vol-${1 + (i % 5000)}`, `87${String(1 + (i % 6000)).padStart(8, '0')}`][i % 5];
  };
  const filas: { nombre: string; n: number; ms: number[]; meta: number }[] = [];

  await medir(20, (i) => get(`/busqueda?q=${encodeURIComponent(consultas(i))}`)); // calentamiento
  filas.push({ nombre: 'búsqueda (RNF-1)', n: 200, ms: await medir(200, (i) => get(`/busqueda?q=${encodeURIComponent(consultas(i + 7))}`)), meta: 500 });
  filas.push({ nombre: 'ficha del titular (RNF-2)', n: 200, ms: await medir(200, (i) => get(`/titulares/${MUESTRA.titulares[(i * 7) % MUESTRA.titulares.length]}`)), meta: 1000 });

  // Spec 056 (AC-3): la lista de Caja sobre 6,000 titulares y 15,000 TAGs. Rota orden, filtros, páginas hondas, el tamaño máximo y la búsqueda.
  const listas = (i: number): string => [
    '', '?orden=estado&tamano=50', `?pagina=${1 + (i % 240)}`, '?estado=moroso&orden=unidad&direccion=desc', `?q=${encodeURIComponent(consultas(i))}`, `?q=${encodeURIComponent(nombres[i % nombres.length])}&estado=moroso&tipo=residente`,
  ][i % 6];
  await medir(12, (i) => get(`/titulares${listas(i)}`)); // calentamiento
  filas.push({ nombre: 'lista de titulares (056 AC-3)', n: 300, ms: await medir(300, (i) => get(`/titulares${listas(i)}`)), meta: 500 });

  let llave = Date.now();
  // Spec 036: la caja exige `desde` (el mes que toca). Se pide a la vista previa de cada TAG que se va a cobrar ANTES de medir, así que no entra en ningún tiempo.
  const desdes = new Map<string, string>();
  for (const tag of MUESTRA.tags.slice(0, 350)) {
    const r = await fetch(`${BASE}${V}/cobro/vista-previa`, {
      method: 'POST', headers: { cookie, origin: ORIGEN, 'content-type': 'application/json' },
      body: JSON.stringify({ titularId: tag.titular_id, metodo: 'efectivo', renglones: [{ tagId: tag.id, esquema: 'mensual', meses: 1 }] }),
    });
    const vista = (await r.json()) as { renglones?: { tagId: string | null; desdeMes: string | null }[] };
    const desde = vista.renglones?.find((x) => x.tagId === tag.id)?.desdeMes;
    if (r.status !== 200 || !desde) throw new Error(`Sin \`desde\` para el TAG ${tag.id}: vista previa ${r.status}`);
    desdes.set(tag.id, desde);
  }
  const cobrar = (c: string, tag: { id: string; titular_id: string }, k: string) =>
    fetch(`${BASE}${V}/tickets`, {
      method: 'POST',
      headers: { cookie: c, origin: ORIGEN, 'content-type': 'application/json', 'idempotency-key': k },
      body: JSON.stringify({ titularId: tag.titular_id, metodo: 'efectivo', totalEsperadoCentavos: 9000, renglones: [{ tagId: tag.id, esquema: 'mensual', desde: desdes.get(tag.id), meses: 1 }] }),
    });
  filas.push({ nombre: 'guardar ticket (RNF-3)', n: 200, ms: await medir(200, (i) => cobrar(cookie, MUESTRA.tags[i], `perf-${llave++}`)), meta: 1000 });

  // RNF-6: 3 cajeros a la vez, 50 tickets cada uno, sobre TAGs distintos
  const cajeros = await Promise.all(['caja.volumen', 'caja2.volumen', 'caja3.volumen'].map(entrar));
  const t0 = process.hrtime.bigint();
  const lotes = await Promise.all(cajeros.map((c, j) => medir(50, (i) => cobrar(c, MUESTRA.tags[200 + j * 50 + i], `perf-${llave++}`))));
  const total = Number(process.hrtime.bigint() - t0) / 1e6;
  filas.push({ nombre: 'ticket con 3 cajas a la vez (RNF-6)', n: 150, ms: lotes.flat(), meta: 1000 });

  // Spec 012 (D-6): reporte de cierre (DÍA/MTD/YTD sobre 100,000 tickets y los gastos del año), su PDF y el corte del día.
  const supervisor = await entrar('super.volumen');
  const comoSupervisor = (u: string) => fetch(`${BASE}${V}${u}`, { headers: { cookie: supervisor, origin: ORIGEN } });
  await medir(5, () => comoSupervisor(`/reportes/cierre?fecha=${FECHA_REPORTE}`)); // calentamiento
  filas.push({ nombre: 'reporte de cierre (012 D-6)', n: 50, ms: await medir(50, () => comoSupervisor(`/reportes/cierre?fecha=${FECHA_REPORTE}`)), meta: 1000 });
  filas.push({ nombre: 'reporte de cierre en PDF (012 D-6)', n: 30, ms: await medir(30, () => comoSupervisor(`/reportes/cierre/pdf?fecha=${FECHA_REPORTE}`)), meta: 2000 });
  filas.push({ nombre: 'corte del día /cierres/dia (011 D-6)', n: 50, ms: await medir(50, () => comoSupervisor(`/cierres/dia?fecha=${FECHA_REPORTE}`)), meta: 500 });

  // Spec 014 (D-18, AC-14): proyección de ingresos sobre los 15,000 TAGs residentes y sus 100,000 tickets (patrón, p_i y backtest).
  const admin = await entrar('admin.volumen');
  const proyectar = () => fetch(`${BASE}${V}/proyecciones`, { method: 'POST', headers: { cookie: admin, origin: ORIGEN, 'content-type': 'application/json' }, body: '{}' });
  await medir(3, proyectar, 201); // calentamiento
  filas.push({ nombre: 'proyección de ingresos (014 D-18)', n: 30, ms: await medir(30, proyectar, 201), meta: 3000 });
  // El PDF de la última corrida: sale de sus filas guardadas (no recalcula), así que mide la lectura y el render.
  const corridaId = ((await (await proyectar()).json()) as { corridaId: string }).corridaId;
  const imprimir = () => fetch(`${BASE}${V}/proyecciones/${corridaId}/pdf`, { headers: { cookie: admin, origin: ORIGEN } });
  await medir(3, imprimir); // calentamiento
  filas.push({ nombre: 'proyección en PDF (014 D-18)', n: 30, ms: await medir(30, imprimir), meta: 2000 });

  console.log('| Medición | Repeticiones | p50 ms | p95 ms | p99 ms | máx ms | Meta p95 | Cumple |');
  console.log('|---|---|---|---|---|---|---|---|');
  let falla = false;
  for (const f of filas) {
    const cumple = p(f.ms, 0.95) <= f.meta;
    falla ||= !cumple;
    console.log(`| ${f.nombre} | ${f.n} | ${redondea(p(f.ms, 0.5))} | ${redondea(p(f.ms, 0.95))} | ${redondea(p(f.ms, 0.99))} | ${redondea(Math.max(...f.ms))} | ${f.meta} | ${cumple ? 'sí' : 'NO'} |`);
  }
  console.log(`\n150 tickets de 3 cajeros en paralelo: ${redondea(total)} ms en total.`);
  process.exit(falla ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
