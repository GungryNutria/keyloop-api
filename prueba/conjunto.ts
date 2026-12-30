/**
 * SOLO en las ramas `prueba/conjunto-*`: lo que va a pasar al publicar de la 041 a la 045. La API publicada llena una base con datos ficticios; encima
 * arranca la imagen de producción del conjunto, que migra al arrancar. Lo usa `.github/workflows/conjunto.yml`.
 *   sembrar <dir>   con la API publicada: cobros, anulación, gasto, TAG cancelado e importaciones; guarda lo que responde
 *   foto            copia todas las tablas al esquema `antes`
 *   comparar        cada fila de antes sigue igual en sus columnas de siempre
 *   vieja           la API publicada sigue cobrando sobre la base ya migrada (los minutos del despliegue)
 *   despues <dir>   con la API nueva: todo lo de antes se lee igual, y lo nuevo funciona
 *   regreso <dir>   la imagen publicada vuelve a arrancar sobre la base ya migrada y usada: qué funciona y qué no
 *   secuelas <dir>  otra vez con la API nueva: qué dejó mal ese regreso
 *   reparado <dir>  después de `scripts/regreso-041-045.sql` ya no queda nada mal
 */
import { isDeepStrictEqual } from 'node:util';
import { readFileSync, writeFileSync } from 'node:fs';
import ExcelJS from 'exceljs';
import { Client } from 'pg';

const BASE = process.env.BASE ?? 'http://localhost:3100';
const V = `${BASE}/api/v1`;
const ORIGEN = process.env.ORIGEN ?? 'http://localhost:5173';
const CLIENTE = '203.0.113.7'; // reservada para documentación (RFC 5737)
const FOLIO = '11111111-2222-4333-8444-555555555555';
type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any
type Api = (metodo: string, ruta: string, cuerpo?: object | FormData, estado?: number, llave?: string) => Promise<Json>;

async function entrar(usuario: string, privada = 'Demo Norte'): Promise<Api> {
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
  if (sesion.requiereElegirPrivada) await api('PUT', '/sesion/privada', { privadaId: (sesion.privadas.find((p) => p.nombre === privada) as { id: string }).id });
  return api;
}

const titularDe = async (api: Api, nombre: string): Promise<Json> => {
  const { resultados } = await api('GET', `/busqueda?q=${encodeURIComponent(nombre)}`);
  return api('GET', `/titulares/${resultados.find((x: Json) => x.tipo === 'titular').titularId}`);
};
const tagDe = (t: Json, numero: string): Json => t.tags.find((x: Json) => x.numero === numero);

/** Un ticket como lo manda la caja: vista previa y después el mismo borrador con su total. */
async function vender(api: Api, borrador: Json, llave: string): Promise<Json> {
  const cuerpo = { metodo: 'efectivo', ...borrador } as Json;
  const previa = await api('POST', '/cobro/vista-previa', cuerpo, 200);
  const cuota = previa.renglones.find((x: Json) => x.tipo === 'cuota_unidad');
  return api('POST', '/tickets', { ...cuerpo, ...(cuota ? { cuotaCasa: { ...cuerpo.cuotaCasa, desde: cuota.desdeMes } } : {}), totalEsperadoCentavos: previa.totalCentavos }, 201, llave);
}
const tagNuevo = (titularId: string, numero: string) => ({ titularId, alta: { tags: [{ numero }] }, renglones: [{ tagIndiceAlta: 0, esquema: 'mensual', meses: 1 }], extras: { nuevoTag: 1 } }) as unknown as Json;
const cuotaCasa = (titularId: string) => ({ titularId, renglones: [], cuotaCasa: { meses: 1 } }) as unknown as Json;
const anular = (admin: Api, id: string) => admin('POST', `/tickets/${id}/solicitar-anulacion`, { motivo: 'prueba', devolucion: { montoCentavos: 0 } });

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
async function lecturas(caja: Api, admin: Api, sur: Api, g: Json): Promise<Record<string, Json>> {
  const r: Record<string, Json> = {
    tickets: await admin('GET', '/tickets?tamano=50'), maria: await caja('GET', `/titulares/${g.maria}`), ana: await caja('GET', `/titulares/${g.ana}`), configuracion: await admin('GET', '/configuracion'),
    importaciones: await admin('GET', '/importaciones'), pendiente: await admin('GET', `/importaciones/${g.pendiente}`), cierre: await admin('GET', '/reportes/cierre'), historial: await admin('GET', `/titulares/${g.maria}/historial`),
    'sur configuracion': await sur('GET', '/configuracion'), 'sur titular': await sur('GET', `/titulares/${g.casa}`), 'sur vecino': await sur('GET', `/titulares/${g.vecino}`), 'sur propuesta': await sur('GET', `/cobro/propuesta?titularId=${g.casa}`),
  };
  for (const [k, id] of Object.entries(g.tickets as Record<string, string>)) {
    const api = k.startsWith('casa') ? sur : admin;
    r[`ticket ${k}`] = await api('GET', `/tickets/${id}`);
    for (const formato of ['80mm', 'carta']) {
      const { texto } = await api('GET', `/tickets/${id}/pdf?formato=${formato}`);
      r[`pdf ${k} ${formato}`] = { texto: texto.replace(/\/(CreationDate|ID|ModDate)[^\n]*/g, '') } as Json;
    }
  }
  return r;
}

/** Demo Sur pasa a cobrar por casa, con dos vecinos en la misma casa, como lo haría el administrador. */
async function privadaPorCasa(sur: Api): Promise<Json> {
  const encabezado = ['clave_externa', 'tipo', 'nombre', 'celular', 'calle', 'interior', 'tenencia'];
  const { id } = await sur('POST', '/importaciones', await libro({
    Calles: [['nombre', 'clave_corta'], ['Calle Prueba', 'CP']],
    Titulares: [encabezado, ['CASA-1', 'residente', 'Casera Ficticia', '8710000301', 'Calle Prueba', '1', 'propietario'], ['CASA-2', 'residente', 'Vecino Ficticio', '8710000302', 'Calle Prueba', '1', 'inquilino']],
    Tags: [['numero', 'titular', 'pagado_hasta', 'estatus'], ['85000101', 'CASA-1', '2026-11', 'OK'], ['85000102', 'CASA-2', '2026-11', 'OK']],
  }));
  await sur('POST', `/importaciones/${id}/confirmar`, undefined, 200);
  await sur('POST', '/tarifas', { mensualResidente: 9000, mensualProveedor: 11500, mensualPersonalEspecial: 0, cicloEscolar: 20000, nuevoTag: 20000, reposicion: 15000, portaTag: 3000, ivaBp: 1600, mensualUnidad: 25000 });
  await sur('PATCH', '/configuracion', { modalidadCobro: 'por_unidad' });
  const casa = await titularDe(sur, 'Casera Ficticia');
  const [pagada, anulada] = [await vender(sur, cuotaCasa(casa.id), 'conj-casa-1'), await vender(sur, cuotaCasa(casa.id), 'conj-casa-2')];
  await anular(sur, anulada.id);
  return { casa: casa.id, vecino: (await titularDe(sur, 'Vecino Ficticio')).id, tickets: { 'casa pagada': pagada.id, 'casa anulada': anulada.id } } as unknown as Json;
}

async function sembrar(dir: string): Promise<void> {
  const [caja, admin, sur] = [await entrar('caja.norte'), await entrar('admin.demo'), await entrar('admin.demo', 'Demo Sur')];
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
  const pendiente = await admin('POST', '/importaciones', await libro({ Titulares: [titulares[0], ['IMP-1', 'visita_programada', 'Importada Corregida', '8710000201']], Tags: [['numero', 'titular', 'pagado_hasta', 'estatus'], ['85000001', 'IMP-1', '2026-12', 'OK'], ['85000003', 'IMP-1', '2026-12', 'OK'], ['85000002', 'IMP-1', '2026-12', 'OK']] }));
  const porCasa = await privadaPorCasa(sur);
  const guardado = { ...porCasa, maria: maria.id, ana: ana.id, pendiente: pendiente.id, tickets: { vigente: vigente.id, anulado: anulado.id, ...porCasa.tickets } } as unknown as Json;
  writeFileSync(`${dir}/antes.json`, JSON.stringify({ guardado, lecturas: await lecturas(caja, admin, sur, guardado) }));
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
  const [caja, admin, supervisor, sur] = [await entrar('caja.norte'), await entrar('admin.demo'), await entrar('super.norte'), await entrar('admin.demo', 'Demo Sur')];
  const ahora = await lecturas(caja, admin, sur, g);
  // La 042 ya no imprime «TAGs que paga» si es 0, y un ticket de solo cuota de casa siempre lo traía en 0. Es lo único que puede cambiar.
  const textoPdf = (pdf: string) => [...pdf.matchAll(/<([0-9a-f]{2,})>/g)].map((m) => Buffer.from(m[1], 'hex').toString('latin1')).join('');
  const mal = Object.keys(antes).flatMap((k) => k.startsWith('pdf casa')
    ? diferencias(textoPdf(antes[k].texto).replace('TAGs que paga0', ''), textoPdf(ahora[k].texto), k)
    : diferencias(antes[k], ahora[k], k));
  if (mal.length) throw new Error(`Se lee distinto que antes:\n${mal.slice(0, 40).join('\n')}`);
  console.log(`${Object.keys(antes).length} lecturas iguales, incluidos los PDF`);

  // Lo que quedó a medias antes de publicar se termina después.
  const [cambio] = ahora.pendiente.titularesQueCambian.lista;
  if ('conserva' in cambio) throw new Error('una vista previa de antes no sabe qué conserva');
  const confirmada = await admin('POST', `/importaciones/${g.pendiente}/confirmar`, undefined, 200);
  // 85000002 estaba cancelado y el plan de la versión publicada no dice que se iba a reactivar: se queda cancelado.
  if (!isDeepStrictEqual(confirmada.omitidos, [{ numero: '85000002', motivo: 'Se canceló después de la vista previa.' }]) || confirmada.conteos.nuevas !== 1) throw new Error(`confirmar la vista previa vieja: ${JSON.stringify(confirmada)}`);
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
  const conHecha = await cobrar(caja, await titularDe(caja, 'María Ejemplo'), ['10000001'], 'conj-factura-hecha', { requiereFactura: true });
  await supervisor('POST', `/facturas/${conHecha.factura.id}/hecha`, { folioFiscal: FOLIO }, 200);
  const documentos = await caja('GET', `/titulares/${g.maria}/documentos`);
  if (!documentos.habilitado) throw new Error('los documentos deberían estar encendidos aquí');
  const texto = await caja('GET', `/titulares/${g.maria}/firmas/aviso_privacidad/texto`);
  const trazo = { ancho: 400, alto: 200, lineas: [[[20, 180], [20, 20]], [[20, 180], [380, 180]]] };
  const firmado = await caja('POST', `/titulares/${g.maria}/firmas`, { clase: 'aviso_privacidad', version: texto.version, huella: texto.huella, huellaImpreso: texto.huellaImpreso, leidoCompleto: true, trazo });
  const enlace = await caja('POST', `/titulares/${g.ana}/enlaces-firma`);
  const celular = async (ruta: string, cuerpo: object): Promise<Json> => {
    // Como llega detrás de dos proxies: cliente, Traefik, nginx, API.
    const x = await fetch(`${V}/firma/${ruta}`, { method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGEN, 'x-forwarded-for': `${CLIENTE}, 10.0.0.2` }, body: JSON.stringify({ token: enlace.token, ...cuerpo }) });
    if (x.status >= 300) throw new Error(`celular, ${ruta}: ${x.status} ${(await x.text()).slice(0, 300)}`);
    return (await x.json()) as Json;
  };
  await celular('abrir', {});
  const doc = await celular('texto', { clase: 'aviso_privacidad' });
  await celular('firmar', { clase: 'aviso_privacidad', version: doc.version, huella: doc.huella, leidoCompleto: true, trazo });
  const [{ ip }] = (await base((c) => c.query("SELECT ip FROM firmas_titular WHERE medio = 'celular'"))).rows;
  if (process.env.PROXIES === '2' && ip !== CLIENTE) throw new Error(`la firma guardó la IP ${ip} y no la del cliente`);

  // El aviso de un cancelado que vuelve a servir (#187): ese sí se reactiva.
  const reactiva = await admin('POST', '/importaciones', await libro({ Titulares: [['clave_externa', 'tipo', 'nombre', 'celular'], ['IMP-1', 'visita_programada', 'Importada Corregida', '8710000201']], Tags: [['numero', 'titular', 'pagado_hasta', 'estatus'], ['85000002', 'IMP-1', '2026-12', 'OK']] }));
  if (!JSON.stringify(reactiva.advertencias).includes('El TAG 85000002 de Importada Corregida está cancelado. Al importar, vuelve a servir.')) throw new Error(`sin aviso: ${JSON.stringify(reactiva.advertencias)}`);
  const hecha = await admin('POST', `/importaciones/${reactiva.id}/confirmar`, undefined, 200);
  if (hecha.omitidos.length) throw new Error(`avisado y omitido: ${JSON.stringify(hecha.omitidos)}`);

  // La privada que cobra por casa.
  const cuota = await vender(sur, cuotaCasa(g.casa), 'conj-casa-3');
  // Recién publicada la 041 no se puede vender un TAG nuevo hasta registrar su bloque en Inventario.
  const sinBloque = await vender(sur, { titularId: g.casa, alta: { tags: [{ numero: '10000500' }] }, renglones: [], extras: { nuevoTag: 1 } } as unknown as Json, 'conj-sin-bloque').then(() => 'vendido', (e: Error) => e.message);
  if (!sinBloque.includes('TAG_NO_DISPONIBLE')) throw new Error(`sin bloque: ${sinBloque}`);
  await sur('POST', '/inventario/bloques', { primero: '10000500', cantidad: 5, nuevosEsperados: 5 }, 201, 'conj-bloque-sur');
  await vender(sur, { titularId: g.casa, alta: { tags: [{ numero: '10000500' }] }, renglones: [], extras: { nuevoTag: 1 } } as unknown as Json, 'conj-casa-tag');

  // Para el regreso: cosas que solo hizo la versión nueva.
  await supervisor('POST', '/inventario/tags/86000002/estado', { accion: 'bloquear', motivo: 'robado' }, 200);
  const alta = await vender(caja, tagNuevo(g.ana, '86000003'), 'conj-alta');
  const previa = await admin('POST', '/importaciones', await libro({ Titulares: [['clave_externa', 'tipo', 'nombre', 'celular'], ['IMP-9', 'visita_programada', 'De la Nueva', '8710000209']], Tags: [['numero', 'titular'], ['87000009', 'IMP-9']] }));
  writeFileSync(`${dir}/nuevo.json`, JSON.stringify({ mensual: nuevo.id, factura: conFactura.id, hecha: conHecha.id, facturaTotal: conFactura.totalCentavos, cuota: cuota.id, alta: alta.id, previa: previa.id }));
  console.log(`nuevo: ticket ${nuevo.folio}, inventario ${inventario.totales.todos}, bloque ${bloque.primero} a ${bloque.ultimo}, firmas ${firmado.firmas.length}, IP ${ip}, casa ${cuota.casa.clave}`);
}

const problemas: string[] = [];
async function intento(nombre: string, fn: () => Promise<unknown>): Promise<Json | undefined> {
  try {
    const r = (await fn()) as Json;
    console.log(`| ${nombre} | funciona |`);
    return r;
  } catch (e) {
    problemas.push(nombre);
    console.log(`| ${nombre} | FALLA: ${(e as Error).message.slice(0, 260)} |`);
    return undefined;
  }
}

async function regreso(dir: string): Promise<void> {
  const g = (JSON.parse(readFileSync(`${dir}/antes.json`, 'utf8')) as { guardado: Json }).guardado;
  const n = JSON.parse(readFileSync(`${dir}/nuevo.json`, 'utf8')) as Json;
  const [caja, admin, sur] = [await entrar('caja.norte'), await entrar('admin.demo'), await entrar('admin.demo', 'Demo Sur')];
  await intento('leer todo lo de antes', () => lecturas(caja, admin, sur, g));
  await intento('leer y reimprimir el ticket con factura, con su total', async () => {
    const t = await admin('GET', `/tickets/${n.factura}`);
    if (t.totalCentavos !== n.facturaTotal) throw new Error(`total ${t.totalCentavos}, era ${n.facturaTotal}`);
    return admin('GET', `/tickets/${n.factura}/pdf?formato=80mm`);
  });
  const mensual = await intento('cobrar una mensualidad', async () => cobrar(caja, await titularDe(caja, 'Ana Prueba'), ['10000003'], 'reg-1'));
  await intento('anular esa mensualidad', () => anular(admin, mensual?.id));
  await intento('alta sin cobro (POST /titulares)', () => caja('POST', '/titulares', { tipo: 'visita_programada', nombre: 'Alta Sin Cobro', celular: '8710000401', tags: [{ numero: '87000001' }] }));
  const alta = await intento('alta con cobro y TAG que no está en el inventario', () => vender(caja, { alta: { titular: { tipo: 'proveedor', nombre: 'Alta Con Cobro', celular: '8710000402', razonSocial: 'Ficticia SA' }, tags: [{ numero: '87000002' }] }, renglones: [{ tagIndiceAlta: 0, esquema: 'mensual', meses: 1 }], extras: { nuevoTag: 1 } } as unknown as Json, 'reg-2'));
  await intento('anular esa alta', () => anular(admin, alta?.id));
  await intento('vender un TAG Libre del inventario', () => vender(caja, tagNuevo(g.ana, '86000001'), 'reg-3'));
  await intento('vender un TAG que se devolvió', () => vender(caja, tagNuevo(g.ana, '10000004'), 'reg-4'));
  await intento('negarse a vender un TAG bloqueado por robo', async () => {
    const r = await vender(caja, tagNuevo(g.ana, '86000002'), 'reg-5').then(() => 'lo vendió', (e: Error) => e.message);
    if (!/: (409|422) /.test(r)) throw new Error(r);
    return {};
  });
  await intento('anular un alta que hizo la versión nueva', () => anular(admin, n.alta));
  await intento('anular un ticket con la factura ya hecha', () => anular(admin, n.hecha));
  await intento('anular un ticket con factura', () => anular(admin, n.factura));
  await intento('anular una mensualidad que cobró la versión nueva', () => anular(admin, n.mensual));
  await intento('importar y confirmar un libro', async () => {
    const p = await admin('POST', '/importaciones', await libro({ Titulares: [['clave_externa', 'tipo', 'nombre', 'celular'], ['REG-1', 'visita_programada', 'Importada Regreso', '8710000403']], Tags: [['numero', 'titular', 'pagado_hasta'], ['87000003', 'REG-1', '2026-12'], ['86000004', 'REG-1', '2026-12']] }));
    if (p.errores.length) throw new Error(JSON.stringify(p.errores));
    return admin('POST', `/importaciones/${p.id}/confirmar`, undefined, 200);
  });
  await intento('confirmar una vista previa que hizo la versión nueva', () => admin('POST', `/importaciones/${n.previa}/confirmar`, undefined, 200));
  const cuota = await intento('por casa: cobrar la cuota', () => vender(sur, cuotaCasa(g.casa), 'reg-casa'));
  await intento('por casa: anular esa cuota', () => anular(sur, cuota?.id));
  await intento('por casa: anular la cuota que cobró la versión nueva', () => anular(sur, n.cuota));
  await intento('por casa: importar', async () => {
    const p = await sur('POST', '/importaciones', await libro({ Titulares: [['clave_externa', 'tipo', 'nombre', 'celular', 'calle', 'interior', 'tenencia'], ['CASA-3', 'residente', 'Otra Casa', '8710000303', 'Calle Prueba', '3', 'propietario']], Tags: [['numero', 'titular', 'pagado_hasta'], ['85000103', 'CASA-3', '2026-11']] }));
    if (p.errores.length) throw new Error(JSON.stringify(p.errores));
    return sur('POST', `/importaciones/${p.id}/confirmar`, undefined, 200);
  });
  await intento('reporte del día', () => admin('GET', '/reportes/cierre'));
  await intento('gasto', () => caja('POST', '/gastos', { montoCentavos: 100, concepto: 'Prueba' }, 201, 'reg-g'));
  comprobar('regreso', problemas);
}

async function noCuadra(): Promise<void> {
  const filas = async (nombre: string, sql: string) => {
    const x = (await base((c) => c.query(sql))).rows;
    console.log(`| ${nombre} | ${x.length === 0 ? 'nada' : x.map((f) => Object.values(f).join(' ')).join(', ')} |`);
    if (x.length > 0) problemas.push(nombre);
  };
  await filas('TAGs de alguien que no están en el inventario', 'SELECT g.numero FROM tags g LEFT JOIN inventario_tags i ON i.privada_id = g.privada_id AND i.numero = g.numero WHERE g.asignacion_actual AND i.id IS NULL ORDER BY 1');
  await filas('TAGs de alguien que el inventario da por Libres o bloqueados', "SELECT g.numero, i.estado FROM tags g JOIN inventario_tags i ON i.privada_id = g.privada_id AND i.numero = g.numero WHERE g.asignacion_actual AND i.estado <> 'entregado' ORDER BY 1");
  await filas('TAGs que el inventario da por entregados y no son de nadie', "SELECT i.numero FROM inventario_tags i WHERE i.estado = 'entregado' AND NOT EXISTS (SELECT 1 FROM tags g WHERE g.privada_id = i.privada_id AND g.numero = i.numero AND g.asignacion_actual) ORDER BY 1");
  await filas('casas que no cuadran con sus TAGs', "SELECT u.clave, g.numero FROM tags g JOIN titulares t ON t.id = g.titular_id JOIN unidades u ON u.id = t.unidad_id JOIN privadas p ON p.id = g.privada_id WHERE p.modalidad_cobro = 'por_unidad' AND t.tipo = 'residente' AND t.estado = 'activo' AND g.estado_admin <> 'cancelado' AND NOT g.sin_cobro AND g.pagado_hasta IS DISTINCT FROM u.pagado_hasta ORDER BY 1, 2");
}
async function facturaAnulada(admin: Api, n: Json): Promise<void> {
  await intento('las facturas de los tickets que anuló la vieja quedan como las deja la nueva', async () => {
    const [f, h] = [await admin('GET', `/tickets/${n.factura}`), await admin('GET', `/tickets/${n.hecha}`)];
    const quedaron = [f.estado, f.factura.estado, h.estado, h.factura.estado, h.factura.folioFiscal?.toLowerCase()];
    if (!isDeepStrictEqual(quedaron, ['anulado', 'cancelada', 'anulado', 'por_cancelar', FOLIO])) throw new Error(quedaron.join(', '));
    const { rows } = await base((c) => c.query("SELECT DISTINCT motivo_cancelacion AS m FROM solicitudes_factura WHERE ticket_id = ANY ($1)", [[n.factura, n.hecha]]));
    if (!isDeepStrictEqual(rows, [{ m: 'Se anuló el ticket' }])) throw new Error(JSON.stringify(rows));
    return {};
  });
}

/** Lo que el regreso deja mal, visto por la versión nueva y por la base. */
async function secuelas(dir: string): Promise<void> {
  const g = (JSON.parse(readFileSync(`${dir}/antes.json`, 'utf8')) as { guardado: Json }).guardado;
  const n = JSON.parse(readFileSync(`${dir}/nuevo.json`, 'utf8')) as Json;
  await noCuadra();
  const [caja, admin, sur] = [await entrar('caja.norte'), await entrar('admin.demo'), await entrar('admin.demo', 'Demo Sur')];
  await intento('leer todo con la nueva', () => lecturas(caja, admin, sur, g));
  await facturaAnulada(admin, n);
  await intento('cobrarle a quien la vieja dio un TAG', async () => cobrar(caja, await titularDe(caja, 'Ana Prueba'), ['86000001'], 'sec-1'));
  await intento('la nueva no vende otra vez los que entregó la vieja', async () => {
    for (const numero of ['86000001', '87000001', '87000003']) {
      const r = await vender(caja, tagNuevo(g.maria, numero), `sec-${numero}`).then(() => 'vendido', (e: Error) => e.message);
      if (!/: (409|422) /.test(r)) throw new Error(`${numero}: ${r}`);
    }
    return {};
  });
  await intento('volver a importar los TAGs del regreso los registra', async () => {
    const p = await admin('POST', '/importaciones', await libro({ Titulares: [['clave_externa', 'tipo', 'nombre', 'celular'], ['REG-1', 'visita_programada', 'Importada Regreso', '8710000403']], Tags: [['numero', 'titular', 'pagado_hasta'], ['87000003', 'REG-1', '2026-12'], ['86000004', 'REG-1', '2026-12']] }));
    if (p.errores.length) throw new Error(JSON.stringify(p.errores));
    await admin('POST', `/importaciones/${p.id}/confirmar`, undefined, 200);
    const { rows } = await base((c) => c.query("SELECT numero FROM inventario_tags WHERE numero = ANY ('{87000003,86000004}') AND estado = 'entregado'"));
    if (rows.length !== 2) throw new Error(`registrados: ${JSON.stringify(rows)}`);
    return {};
  });
  await intento('registrar un bloque corrige los que faltan', async () => {
    const v = await admin('POST', '/inventario/bloques/vista-previa', { primero: '87000001', cantidad: 10 }, 200);
    await admin('POST', '/inventario/bloques', { primero: '87000001', cantidad: 10, nuevosEsperados: v.nuevos }, 201, 'sec-bloque');
    const { rows } = await base((c) => c.query("SELECT estado FROM inventario_tags WHERE numero = '87000001'"));
    if (rows[0]?.estado !== 'entregado') throw new Error(JSON.stringify(rows));
    return {};
  });
  comprobar('secuelas', problemas);
}

/** Después de `scripts/regreso-041-045.sql`. */
async function reparado(dir: string): Promise<void> {
  await noCuadra();
  await facturaAnulada(await entrar('admin.demo'), JSON.parse(readFileSync(`${dir}/nuevo.json`, 'utf8')) as Json);
  comprobar('reparado', problemas);
}

/** Lo que ya se sabe que falla: si cambia, la prueba falla para que se vuelva a mirar el plan de regreso. */
const CONOCIDOS: Record<string, string[]> = {
  regreso: ['negarse a vender un TAG bloqueado por robo'],
  secuelas: ['TAGs de alguien que no están en el inventario', 'TAGs de alguien que el inventario da por Libres o bloqueados', 'las facturas de los tickets que anuló la vieja quedan como las deja la nueva'],
  reparado: [],
};
function comprobar(que: string, hallados: string[]): void {
  if (!isDeepStrictEqual(hallados, CONOCIDOS[que])) throw new Error(`${que}: se esperaba ${JSON.stringify(CONOCIDOS[que])} y salió ${JSON.stringify(hallados)}`);
}

const [orden, dir = '.'] = process.argv.slice(2);
const ORDENES: Record<string, () => Promise<unknown>> = { sembrar: () => sembrar(dir), foto, comparar, vieja, despues: () => despues(dir), regreso: () => regreso(dir), secuelas: () => secuelas(dir), reparado: () => reparado(dir) };
(ORDENES[orden] ?? (() => Promise.reject(new Error(`orden desconocida: ${orden}`))))().catch((e: Error) => {
  console.error(e.message);
  process.exit(1);
});
