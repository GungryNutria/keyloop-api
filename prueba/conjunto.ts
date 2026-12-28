/**
 * SOLO en las ramas `prueba/conjunto-*`: lo que va a pasar al publicar de la 041 a la 045. La API publicada llena una base con datos ficticios; encima
 * arranca la imagen de producción del conjunto, que migra al arrancar. Lo usa `.github/workflows/conjunto.yml`.
 *   sembrar <dir>   con la API publicada: cobros, anulación, gasto, TAG cancelado e importaciones; guarda lo que responde
 *   foto            copia todas las tablas al esquema `antes`
 *   comparar        cada fila de antes sigue igual en sus columnas de siempre
 *   vieja           la API publicada sigue cobrando sobre la base ya migrada (los minutos del despliegue)
 *   despues <dir>   con la API nueva: todo lo de antes se lee igual, y lo nuevo funciona
 */
import { isDeepStrictEqual } from 'node:util';
import { readFileSync, writeFileSync } from 'node:fs';
import ExcelJS from 'exceljs';
import { Client } from 'pg';

const BASE = process.env.BASE ?? 'http://localhost:3100';
const V = `${BASE}/api/v1`;
const ORIGEN = 'http://localhost:5173';
type Json = Record<string, never> & { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any
type Api = (metodo: string, ruta: string, cuerpo?: object | FormData, estado?: number, llave?: string) => Promise<Json>;

async function entrar(usuario: string): Promise<Api> {
  const r = await fetch(`${V}/sesion`, { method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGEN }, body: JSON.stringify({ usuario, contrasena: 'demo-f1-no-real' }) });
  if (r.status !== 200) throw new Error(`entrar ${usuario}: ${r.status} ${await r.text()}`);
  const cookie = (r.headers.get('set-cookie') as string).split(';')[0];
  const api: Api = async (metodo, ruta, cuerpo, estado = metodo === 'POST' ? 201 : 200, llave) => {
    const forma = cuerpo instanceof FormData;
    const x = await fetch(`${V}${ruta}`, {
      method: metodo, headers: { origin: ORIGEN, cookie, ...(cuerpo && !forma ? { 'content-type': 'application/json' } : {}), ...(llave ? { 'idempotency-key': llave } : {}) },
      ...(cuerpo ? { body: forma ? cuerpo : JSON.stringify(cuerpo) } : {}),
    });
    const texto = await x.text();
    if (x.status !== estado) throw new Error(`${metodo} ${ruta}: ${x.status} (esperaba ${estado}) ${texto.slice(0, 400)}`);
    return texto && x.headers.get('content-type')?.includes('json') ? JSON.parse(texto) : ({ texto } as Json);
  };
  const sesion = (await r.json()) as { requiereElegirPrivada: boolean; privadas: { id: string; nombre: string }[] };
  if (sesion.requiereElegirPrivada) await api('PUT', '/sesion/privada', { privadaId: (sesion.privadas.find((p) => p.nombre === 'Demo Norte') as { id: string }).id });
  return api;
}

const titularDe = async (api: Api, nombre: string): Promise<Json> => {
  const { resultados } = await api('GET', `/busqueda?q=${encodeURIComponent(nombre)}`);
  return api('GET', `/titulares/${resultados.find((x: Json) => x.tipo === 'titular').titularId}`);
};
const tagDe = (t: Json, numero: string): Json => t.tags.find((x: Json) => x.numero === numero);

/** Cobra mensualidades como la caja: vista previa y ticket con su total. */
async function cobrar(api: Api, t: Json, numeros: string[], llave: string, extra: object = {}): Promise<Json> {
  const base = { ...extra, titularId: t.id, metodo: 'efectivo', renglones: numeros.map((n) => ({ tagId: tagDe(t, n).id, esquema: 'mensual', meses: 1 })) };
  const previa = await api('POST', '/cobro/vista-previa', base, 200);
  const renglones = base.renglones.map((r) => ({ ...r, desde: previa.renglones.find((x: Json) => x.tagId === r.tagId && x.tipo === 'mensual').desdeMes }));
  return api('POST', '/tickets', { ...base, renglones, totalEsperadoCentavos: previa.totalCentavos }, 201, llave);
}

async function libro(hojas: Record<string, (string | number)[][]>): Promise<FormData> {
  const wb = new ExcelJS.Workbook();
  for (const [nombre, filas] of Object.entries(hojas)) filas.forEach((f) => (wb.getWorksheet(nombre) ?? wb.addWorksheet(nombre)).addRow(f));
  const f = new FormData();
  f.append('archivo', new Blob([new Uint8Array(await wb.xlsx.writeBuffer())]), 'conjunto.xlsx');
  return f;
}

/** Lo que un usuario vería antes y después. Solo lecturas. */
async function lecturas(caja: Api, admin: Api, g: Json): Promise<Record<string, Json>> {
  const r: Record<string, Json> = {
    tickets: await admin('GET', '/tickets?tamano=50'), maria: await caja('GET', `/titulares/${g.maria}`), ana: await caja('GET', `/titulares/${g.ana}`), configuracion: await admin('GET', '/configuracion'),
    importaciones: await admin('GET', '/importaciones'), pendiente: await admin('GET', `/importaciones/${g.pendiente}`), cierre: await admin('GET', '/reportes/cierre'), historial: await admin('GET', `/titulares/${g.maria}/historial`),
  };
  for (const [k, id] of Object.entries(g.tickets as Record<string, string>)) {
    r[`ticket ${k}`] = await admin('GET', `/tickets/${id}`);
    for (const formato of ['80mm', 'carta']) {
      const { texto } = await admin('GET', `/tickets/${id}/pdf?formato=${formato}`);
      r[`pdf ${k} ${formato}`] = { texto: texto.replace(/\/(CreationDate|ID|ModDate)[^\n]*/g, '') } as Json;
    }
  }
  return r;
}

async function sembrar(dir: string): Promise<void> {
  const [caja, admin] = [await entrar('caja.norte'), await entrar('admin.demo')];
  let maria = await titularDe(caja, 'María Ejemplo');
  const ana = await titularDe(caja, 'Ana Prueba');
  const vigente = await cobrar(caja, maria, ['10000001'], 'conj-1');
  maria = await titularDe(caja, 'María Ejemplo');
  const anulado = await cobrar(caja, maria, ['10000002'], 'conj-2');
  await admin('POST', `/tickets/${anulado.id}/solicitar-anulacion`, { motivo: 'prueba', devolucion: { montoCentavos: 1000, metodo: 'efectivo' } });
  await caja('POST', `/tickets/${vigente.id}/solicitar-anulacion`, { motivo: 'queda pendiente', devolucion: { montoCentavos: 0 } });
  await caja('POST', '/gastos', { montoCentavos: 5000, concepto: 'Prueba' }, 201, 'conj-g');
  const especial = await titularDe(caja, 'José Muestra');
  await admin('POST', `/tags/${tagDe(especial, '10000004').id}/estado`, { accion: 'cancelar', motivo: 'prueba' }, 200).catch(() => admin('POST', `/tags/${tagDe(especial, '10000004').id}/estado`, { accion: 'cancelar', motivo: 'prueba' }, 201));
  const titulares = [['clave_externa', 'tipo', 'nombre', 'celular'], ['IMP-1', 'visita_programada', 'Importada Uno', '8710000201']];
  const hecha = await admin('POST', '/importaciones', await libro({ Titulares: titulares, Tags: [['numero', 'titular', 'pagado_hasta', 'estatus'], ['85000001', 'IMP-1', '2026-12', 'OK'], ['85000002', 'IMP-1', '2026-12', 'CANCELAR']] }));
  await admin('POST', `/importaciones/${hecha.id}/confirmar`, undefined, 200);
  // Una vista previa que se queda sin confirmar: alguien la dejó abierta antes de publicar.
  const pendiente = await admin('POST', '/importaciones', await libro({ Titulares: [titulares[0], ['IMP-1', 'visita_programada', 'Importada Corregida', '8710000201']], Tags: [['numero', 'titular', 'pagado_hasta', 'estatus'], ['85000001', 'IMP-1', '2026-12', 'OK'], ['85000003', 'IMP-1', '2026-12', 'OK']] }));
  const guardado = { maria: maria.id, ana: ana.id, pendiente: pendiente.id, tickets: { vigente: vigente.id, anulado: anulado.id } } as unknown as Json;
  writeFileSync(`${dir}/antes.json`, JSON.stringify({ guardado, lecturas: await lecturas(caja, admin, guardado) }));
  console.log('sembrado con la API publicada');
}

/** Lo que tenía una respuesta de antes y hoy es distinto; lo que solo se agregó no cuenta. */
function diferencias(antes: unknown, ahora: unknown, ruta = ''): string[] {
  if (Array.isArray(antes) && Array.isArray(ahora)) return antes.length !== ahora.length ? [`${ruta}: ${antes.length} → ${ahora.length} elementos`] : antes.flatMap((x, i) => diferencias(x, ahora[i], `${ruta}[${i}]`));
  if (antes && ahora && typeof antes === 'object' && typeof ahora === 'object') return Object.entries(antes).flatMap(([k, x]) => (k in ahora ? diferencias(x, (ahora as Json)[k], `${ruta}.${k}`) : [`${ruta}.${k}: ya no está`]));
  return isDeepStrictEqual(antes, ahora) ? [] : [`${ruta}: ${JSON.stringify(antes)?.slice(0, 80)} → ${JSON.stringify(ahora)?.slice(0, 80)}`];
}

async function base<T>(fn: (c: Client) => Promise<T>): Promise<T> {
  const c = new Client({ connectionString: process.env.ADMIN_URL });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}
const tablas = async (c: Client, esquema: string) => (await c.query('SELECT tablename AS t FROM pg_tables WHERE schemaname = $1 ORDER BY 1', [esquema])).rows.map((r) => r.t as string);

const foto = () => base(async (c) => {
  await c.query('DROP SCHEMA IF EXISTS antes CASCADE; CREATE SCHEMA antes');
  const todas = await tablas(c, 'public');
  for (const t of todas) await c.query(`CREATE TABLE antes."${t}" AS TABLE public."${t}"`);
  const [{ n }] = (await c.query('SELECT (SELECT count(*) FROM antes.tickets) AS n')).rows;
  console.log(`foto de ${todas.length} tablas, ${n} tickets`);
});

const comparar = () => base(async (c) => {
  const mal: string[] = [];
  let filas = 0;
  for (const t of await tablas(c, 'antes')) {
    if (t === 'migrations') continue; // aquí sí se agregan
    const columnas = (await c.query("SELECT quote_ident(column_name) AS c, EXISTS (SELECT 1 FROM information_schema.columns n WHERE n.table_schema = 'public' AND n.table_name = $1 AND n.column_name = v.column_name) AS sigue FROM information_schema.columns v WHERE table_schema = 'antes' AND table_name = $1", [t])).rows;
    for (const x of columnas) if (!x.sigue) mal.push(`${t}.${x.c}: la columna ya no existe`);
    const lista = columnas.filter((x) => x.sigue).map((x) => x.c).join(', ');
    const de = (e: string) => `SELECT to_jsonb(x)::text FROM (SELECT ${lista} FROM ${e}."${t}") x`;
    const [r] = (await c.query(`SELECT (SELECT count(*)::int FROM antes."${t}") AS total, (SELECT count(*)::int FROM (${de('antes')} EXCEPT ALL ${de('public')}) d) AS cambiadas, (SELECT count(*)::int FROM (${de('public')} EXCEPT ALL ${de('antes')}) d) AS nuevas`)).rows;
    filas += r.total;
    if (r.cambiadas || r.nuevas) mal.push(`${t}: ${r.cambiadas} filas cambiadas o perdidas, ${r.nuevas} distintas o nuevas`);
  }
  if (mal.length) throw new Error(`La migración movió datos:\n${mal.join('\n')}`);
  const [inv] = (await c.query("SELECT (SELECT count(*)::int FROM tags WHERE asignacion_actual) AS tags, (SELECT count(*)::int FROM inventario_tags WHERE estado = 'entregado') AS entregados, (SELECT count(*)::int FROM tags g LEFT JOIN inventario_tags i ON i.privada_id = g.privada_id AND i.numero = g.numero WHERE g.asignacion_actual AND i.id IS NULL) AS sin_registrar")).rows;
  if (inv.tags !== inv.entregados || inv.sin_registrar) throw new Error(`Inventario: ${JSON.stringify(inv)}`);
  console.log(`${filas} filas iguales; ${inv.tags} TAGs registrados en el inventario`);
});

async function vieja(): Promise<void> {
  const caja = await entrar('caja.norte');
  const t = await cobrar(caja, await titularDe(caja, 'Ana Prueba'), ['10000003'], 'conj-vieja');
  console.log(`la API publicada cobró el ticket ${t.folio} sobre la base migrada`);
}

async function despues(dir: string): Promise<void> {
  const { guardado: g, lecturas: antes } = JSON.parse(readFileSync(`${dir}/antes.json`, 'utf8')) as { guardado: Json; lecturas: Record<string, Json> };
  const [caja, admin, supervisor] = [await entrar('caja.norte'), await entrar('admin.demo'), await entrar('super.norte')];
  const ahora = await lecturas(caja, admin, g);
  const mal = Object.keys(antes).flatMap((k) => diferencias(antes[k], ahora[k], k));
  if (mal.length) throw new Error(`Se lee distinto que antes:\n${mal.slice(0, 40).join('\n')}`);
  console.log(`${Object.keys(antes).length} lecturas iguales, incluidos los PDF`);

  // Lo que quedó a medias antes de publicar se termina después.
  const [cambio] = ahora.pendiente.titularesQueCambian.lista;
  if ('conserva' in cambio) throw new Error('una vista previa de antes no sabe qué conserva');
  const confirmada = await admin('POST', `/importaciones/${g.pendiente}/confirmar`, undefined, 200);
  if (confirmada.omitidos.length || confirmada.conteos.nuevas !== 1) throw new Error(`confirmar la vista previa vieja: ${JSON.stringify(confirmada)}`);
  const pendientes = await supervisor('GET', '/solicitudes?estado=pendiente');
  await supervisor('POST', `/solicitudes/${pendientes.items[0].id}/aprobar`, {}, 200);

  // Lo nuevo, sobre datos de antes.
  const maria = await titularDe(caja, 'María Ejemplo');
  const nuevo = await cobrar(caja, maria, ['10000001'], 'conj-despues');
  const inventario = await admin('GET', '/inventario/tags');
  const bloque = await admin('POST', '/inventario/bloques', { primero: '86000001', cantidad: 10, nuevosEsperados: 10 }, 201, 'conj-bloque');
  const cancelado = await admin('GET', '/inventario/tags/10000004');
  if (cancelado.estado !== 'no_devuelto') throw new Error(`10000004 cancelado antes de publicar: ${cancelado.estado}`);
  await supervisor('POST', '/inventario/tags/10000004/estado', { accion: 'devolver' }, 200);
  await caja('PUT', `/titulares/${g.maria}/datos-fiscales`, { rfc: 'PUAA900101AB1', razonSocial: 'Persona Ficticia', regimenFiscal: '612', codigoPostal: '27000', usoCfdi: 'G03', correo: 'ficticio@ejemplo.test' });
  const conFactura = await cobrar(caja, await titularDe(caja, 'María Ejemplo'), ['10000001'], 'conj-factura', { requiereFactura: true });
  if (!conFactura.requiereFactura || !(conFactura.ivaCentavos > 0)) throw new Error(`ticket con factura: ${JSON.stringify(conFactura).slice(0, 200)}`);
  const documentos = await caja('GET', `/titulares/${g.maria}/documentos`);
  if (!documentos.habilitado) throw new Error('los documentos deberían estar encendidos aquí');
  const texto = await caja('GET', `/titulares/${g.maria}/firmas/aviso_privacidad/texto`);
  const trazo = { ancho: 400, alto: 200, lineas: [[[20, 180], [20, 20]], [[20, 180], [380, 180]]] };
  const firmado = await caja('POST', `/titulares/${g.maria}/firmas`, { clase: 'aviso_privacidad', version: texto.version, huella: texto.huella, huellaImpreso: texto.huellaImpreso, leidoCompleto: true, trazo });
  const enlace = await caja('POST', `/titulares/${g.ana}/enlaces-firma`);
  const abierto = await fetch(`${V}/firma/abrir`, { method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGEN }, body: JSON.stringify({ token: enlace.token }) });
  if (abierto.status !== 200) throw new Error(`abrir en el celular: ${abierto.status}`);
  console.log(`nuevo: ticket ${nuevo.folio}, inventario ${inventario.totales.todos}, bloque ${JSON.stringify(bloque).slice(0, 80)}, firmas ${firmado.firmas.length}`);
}

const [orden, dir = '.'] = process.argv.slice(2);
const ORDENES: Record<string, () => Promise<unknown>> = { sembrar: () => sembrar(dir), foto, comparar, vieja, despues: () => despues(dir) };
(ORDENES[orden] ?? (() => Promise.reject(new Error(`orden desconocida: ${orden}`))))().catch((e: Error) => {
  console.error(e.message);
  process.exit(1);
});
