import { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { createHash, randomBytes } from 'node:crypto';
import { Client } from 'pg';
import request from 'supertest';
import { DataSource, EntityManager } from 'typeorm';
import { configurarApp } from '../src/app';
import { ENVIADOR_CORREO, type EnviadorCorreo } from '../src/comun/correo';
import { AVISO_PRIVACIDAD_VIGENTE } from '../src/core/aviso-privacidad';
import { TERMINOS_VIGENTES } from '../src/core/terminos';
import { MEDIOS_PAGAR, type MedioPago } from '../src/core/pago-en-linea';

import { AppModule } from '../src/app.module';
import { CELULARES_F1R, sembrarF1R } from '../src/db/semillas-f1r';
import { ENVIADOR_CODIGO } from '../src/modulos/residente/codigo';
import { PASARELA_PAGOS, type PasarelaPagos } from '../src/comun/openpay';
import { ContextoDb } from '../src/db/contexto';
import { ENTIDADES } from '../src/db/entidades';
import { NombresSnake } from '../src/db/nombres-snake';
import type { IdsF1 } from './escenarios/f1';

export function crearDs(url: string, max = 4): DataSource {
  return new DataSource({
    type: 'postgres',
    url,
    entities: ENTIDADES,
    namingStrategy: new NombresSnake(),
    uuidExtension: 'pgcrypto',
    installExtensions: false,
    synchronize: false,
    extra: { max },
  });
}

/** Conexión como `keyloop_app`, el rol sin BYPASSRLS con el que corre la API. */
export function dsApp(max = 4): DataSource {
  return crearDs(process.env.TEST_DB_APP_URL as string, max);
}

export function idsF1(): IdsF1 {
  return JSON.parse(process.env.TEST_F1_IDS as string) as IdsF1;
}

/** Como conContexto, pero siempre revierte: sirve para probar escrituras sin ensuciar F1. */
export async function probar<T>(ds: DataSource, ctx: ContextoDb, fn: (m: EntityManager) => Promise<T>): Promise<T> {
  const qr = ds.createQueryRunner();
  await qr.connect();
  try {
    await qr.startTransaction();
    await qr.query(
      "SELECT set_config('app.empresa_id', $1, true), set_config('app.privadas', $2, true), set_config('app.privada_id', $3, true), set_config('app.rol', $4, true), set_config('app.titular_id', $5, true), set_config('app.cuenta_id', $6, true)",
      [ctx.empresaId ?? '', `{${ctx.privadas.join(',')}}`, ctx.privadaId ?? '', ctx.rol ?? '', ctx.titularId ?? '', ctx.cuentaId ?? ''],
    );
    return await fn(qr.manager);
  } finally {
    if (qr.isTransactionActive) await qr.rollbackTransaction();
    await qr.release();
  }
}

// --- Base aislada y app HTTP, para pruebas que escriben ---

/** Copia F1 en una base propia (plantilla `keyloop_plantilla`) para que las pruebas que escriben no se pisen. */
export async function baseAislada(): Promise<{ urlApp: string; urlOwner: string; urlAdmin: string; destruir: () => Promise<void> }> {
  const admin = new Client({ connectionString: process.env.TEST_PG_ADMIN_URL_USADA });
  await admin.connect();
  const nombre = `keyloop_t_${randomBytes(5).toString('hex')}`;
  // Postgres solo deja copiar una plantilla a la vez: se serializa con un candado.
  await admin.query('SELECT pg_advisory_lock(424242)');
  try {
    await admin.query(`CREATE DATABASE ${nombre} TEMPLATE keyloop_plantilla OWNER keyloop_owner`);
  } finally {
    await admin.query('SELECT pg_advisory_unlock(424242)');
  }
  const url = (rol: string) => (process.env.TEST_DB_APP_URL as string).replace('keyloop_app:app', `${rol}`).replace(/\/keyloop_test$/, `/${nombre}`);
  const urlAdmin = (db: string) => {
    const u = new URL(process.env.TEST_PG_ADMIN_URL_USADA as string);
    u.pathname = `/${db}`;
    return u.toString();
  };
  return {
    urlApp: url('keyloop_app:app'),
    urlOwner: url('keyloop_owner:owner'),
    urlAdmin: urlAdmin(nombre),
    destruir: async () => {
      await admin.query(`DROP DATABASE IF EXISTS ${nombre} WITH (FORCE)`);
      await admin.end();
    },
  };
}

export const ORIGEN = 'http://localhost:5173';
export const PASSWORD = 'demo-f1-no-real';

/** `hoy`: el `KEYLOOP_HOY` de la app (2026-12-05 por omisión, el de F1). */
export async function appHttp(urlApp: string, hoy = '2026-12-05', correo?: EnviadorCorreo): Promise<INestApplication> {
  Object.assign(process.env, { APP_ENV: 'test', DATABASE_URL: urlApp, DATABASE_URL_MIGRACIONES: urlApp, APP_ORIGEN: ORIGEN, KEYLOOP_HOY: hoy });
  delete process.env.RESIDENTES_HABILITADO;
  let armado = Test.createTestingModule({ imports: [AppModule] });
  if (correo) armado = armado.overrideProvider(ENVIADOR_CORREO).useValue(correo);
  const mod = await armado.compile();
  const app = mod.createNestApplication({ logger: process.env.TEST_LOG ? ['error'] : false });
  configurarApp(app);
  await app.init();
  return app;
}

type Metodo = 'get' | 'post' | 'put' | 'patch' | 'delete';

/** Cliente HTTP con la cookie de sesión y el Origin de la web. */
export function cliente(app: INestApplication, cookie?: string, origen: string | null = ORIGEN) {
  const base = (m: Metodo, url: string) => {
    let r = request(app.getHttpServer())[m](url);
    if (origen) r = r.set('Origin', origen);
    if (cookie) r = r.set('Cookie', cookie);
    return r;
  };
  return {
    get: (u: string) => base('get', u),
    post: (u: string, b?: object) => base('post', u).send(b),
    put: (u: string, b?: object) => base('put', u).send(b),
    patch: (u: string, b?: object) => base('patch', u).send(b),
    delete: (u: string) => base('delete', u),
    subir: (u: string, archivo: Buffer, nombre = 'logo.png') => base('put', u).attach('archivo', archivo, nombre),
    enviarArchivo: (u: string, archivo: Buffer, nombre: string) => base('post', u).attach('archivo', archivo, nombre),
  };
}

type Cliente = ReturnType<typeof cliente>;
type RenglonDeCobro = { tagId?: string; esquema?: string; desde?: string };

/**
 * Spec 036 (T1): la caja cobra con `desde` en cada mensualidad, anualidad y cuota de la casa. La web lo toma de la vista previa; este
 * auxiliar hace lo mismo para las pruebas cuyo tema es otro: pide la vista previa del borrador (sin `totalEsperadoCentavos`) y copia a
 * cada renglón que no lo trae el `desdeMes` que ella calculó. Lo que el borrador ya trae no se toca (las pruebas de `desde` lo fijan a
 * mano) y el TAG nuevo del alta y el ciclo se quedan como están. Si la vista previa no responde 200, el borrador sale igual y el ticket
 * dirá por qué.
 */
export async function conDesde<B extends object>(api: Cliente, borrador: B): Promise<B> {
  const { totalEsperadoCentavos, ...paraVer } = borrador as B & { totalEsperadoCentavos?: number; renglones?: object[]; cuotaCasa?: object };
  void totalEsperadoCentavos;
  const previa = await api.post('/api/v1/cobro/vista-previa', { metodo: 'efectivo', ...paraVer });
  if (previa.status !== 200) return borrador;
  const vistos = previa.body.renglones as { tipo: string; tagId: string | null; desdeMes: string | null }[];
  const renglones = (((borrador as { renglones?: object[] }).renglones ?? []) as RenglonDeCobro[]).map((r) => {
    if (r.desde || !r.tagId || (r.esquema !== 'mensual' && r.esquema !== 'anual')) return r;
    const visto = vistos.find((v) => v.tagId === r.tagId && v.tipo === r.esquema);
    return visto?.desdeMes ? { ...r, desde: visto.desdeMes } : r;
  });
  const cuota = (borrador as { cuotaCasa?: object }).cuotaCasa as { desde?: string } | undefined;
  const dela = vistos.find((v) => v.tipo === 'cuota_unidad');
  return {
    ...borrador,
    ...((borrador as { renglones?: object[] }).renglones ? { renglones } : {}),
    ...(cuota && !cuota.desde && dela?.desdeMes ? { cuotaCasa: { ...cuota, desde: dela.desdeMes } } : {}),
  };
}

export async function entrar(app: INestApplication, usuario: string, contrasena = PASSWORD) {
  const res = await cliente(app).post('/api/v1/sesion', { usuario, contrasena });
  const setCookie = (res.headers['set-cookie'] as unknown as string[] | undefined)?.[0];
  return { res, cookie: setCookie?.split(';')[0], setCookie, api: cliente(app, setCookie?.split(';')[0]) };
}

/** App + base aislada + sesiones ya abiertas (con Demo Norte activa) para los usuarios pedidos. */
export async function escenarioHttp(usuarios: string[], opciones: { hoy?: string; correo?: EnviadorCorreo } = {}) {
  const base = await baseAislada();
  const app = await appHttp(base.urlApp, opciones.hoy, opciones.correo);
  const ids = idsF1();
  const sesiones: Record<string, Awaited<ReturnType<typeof entrar>>> = {};
  for (const u of usuarios) {
    sesiones[u] = await entrar(app, u);
    if (sesiones[u].res.body.requiereElegirPrivada) await sesiones[u].api.put('/api/v1/sesion/privada', { privadaId: ids.privadas.norte });
  }
  return {
    app,
    ids,
    base,
    api: (u: string) => sesiones[u].api,
    cerrar: async () => {
      await app.close();
      await base.destruir();
    },
  };
}

/**
 * Espera a que alguna conexión de la base quede bloqueada esperando un candado (`pg_stat_activity.wait_event_type = 'Lock'`): para las
 * pruebas de carrera, que retienen una fila desde otra conexión y lanzan la petición HTTP. `cuantas`: conexiones que deben estar esperando a la
 * vez. Falla si en ~5 s no se juntaron.
 */
export async function esperarBloqueo(db: Client, cuantas = 1): Promise<void> {
  for (let i = 0; i < 200; i++) {
    // Dentro de una transacción, Postgres congela `pg_stat_activity` en la primera lectura: se descarta esa foto en cada vuelta.
    await db.query('SELECT pg_stat_clear_snapshot()');
    const n = (await db.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'")).rows[0].n as number;
    if (n >= cuantas) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('la petición nunca esperó el candado');
}

/** Texto de un PDF generado sin compresión por PDFKit (las cadenas van en hexadecimal). */
export function textoPdf(pdf: Buffer): string {
  const fuente = pdf.toString('latin1');
  return [...fuente.matchAll(/<([0-9a-f]{2,})>/g)].map((m) => Buffer.from(m[1], 'hex').toString('latin1')).join('');
}

/** Texto por página de un PDF de PDFKit sin compresión (reporte de cierre, spec 012, D-7). */
export { paginasPdf, type LineaPdf, type PaginaPdf } from './pdf-paginas';

// --- App de residentes (spec 002) ---

/** El Basic del webhook de Openpay en las pruebas (T-3): en claro aquí; la api solo conoce el SHA-256 de la clave. */
export const WEBHOOK_PRUEBA = { usuario: 'openpay-webhook', clave: 'clave-del-webhook-de-prueba' };

/** Llaves ficticias de Openpay (spec 020 F2) para encender el pago en línea en las pruebas; la pasarela siempre es un falso. */
export const OPENPAY_PRUEBA = {
  OPENPAY_MERCHANT_ID: 'mprueba0000000000000', OPENPAY_LLAVE_PRIVADA: 'sk_00000000000000000000000000000000',
  OPENPAY_WEBHOOK_USUARIO: WEBHOOK_PRUEBA.usuario, OPENPAY_WEBHOOK_CLAVE_SHA256: createHash('sha256').update(WEBHOOK_PRUEBA.clave).digest('hex'),
};

/**
 * Spec 025 (ADR 0008 §2): el medio con que el Pagar crea los pagos nuevos en este archivo de pruebas. En producción es `MEDIOS_PAGAR`
 * (`['spei']`, la tarjeta apagada); las pruebas de la tarjeta de la F2 siguen vivas con `tarjeta`. Cada archivo e2e tiene su propio
 * registro de módulos, así que el cambio no cruza archivos.
 */
export function medioDelPagar(medio: MedioPago): void {
  (MEDIOS_PAGAR as MedioPago[])[0] = medio;
}

/**
 * Con un enviador falso que guarda los códigos; `RESIDENTES_HABILITADO` y la IP detrás de un proxy como en dev. `pasarela` (spec 020 F2):
 * enciende el pago en línea en modo sandbox con ese falso en lugar de Openpay; sin ella, el modo queda apagado. `medio` (spec 025): el del
 * Pagar con la pasarela (por omisión `tarjeta`, el de las pruebas de la F2). `poolMax`: el tamaño del pool de la app (AC-27).
 */
export async function appResidente(urlApp: string, opciones: { habilitado?: boolean; pasarela?: PasarelaPagos; poolMax?: number; medio?: MedioPago; codigoModo?: 'ninguno'; hoy?: string } = {}) {
  if (opciones.pasarela) medioDelPagar(opciones.medio ?? 'tarjeta');
  Object.assign(process.env, {
    APP_ENV: 'test', DATABASE_URL: urlApp, DATABASE_URL_MIGRACIONES: urlApp, APP_ORIGEN: ORIGEN, KEYLOOP_HOY: opciones.hoy ?? '2026-12-05',
    RESIDENTES_HABILITADO: opciones.habilitado === false ? 'false' : 'true', CONFIAR_PROXIES: '1',
  });
  // Spec 031: `CODIGO_MODO` solo se fija si la prueba lo pide (`ninguno`); si no, queda sin definir (el modo por omisión de las pruebas).
  if (opciones.codigoModo) process.env.CODIGO_MODO = opciones.codigoModo;
  else delete process.env.CODIGO_MODO;
  if (opciones.pasarela) Object.assign(process.env, { PAGOS_EN_LINEA_MODO: 'sandbox', ...OPENPAY_PRUEBA });
  else for (const v of ['PAGOS_EN_LINEA_MODO', ...Object.keys(OPENPAY_PRUEBA)]) delete process.env[v];
  const enviados: { celular: string; proposito: string; codigo: string }[] = [];
  let armado = Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(ENVIADOR_CODIGO)
    .useValue(async (celular: string, proposito: string, codigo: string) => void enviados.push({ celular, proposito, codigo }));
  if (opciones.pasarela) armado = armado.overrideProvider(PASARELA_PAGOS).useValue(opciones.pasarela);
  if (opciones.poolMax) armado = armado.overrideProvider(DataSource).useFactory({ factory: () => crearDs(urlApp, opciones.poolMax).initialize() });
  const mod = await armado.compile();
  const app = mod.createNestApplication<NestExpressApplication>({ logger: process.env.TEST_LOG ? ['error'] : false });
  app.set('trust proxy', 1);
  configurarApp(app);
  await app.init();
  /** El último código mandado a ese celular para ese propósito. */
  const ultimoCodigo = (celular: string, proposito = 'activar'): string => {
    const e = [...enviados].reverse().find((x) => x.celular === celular && x.proposito === proposito);
    if (!e) throw new Error(`No se mandó ningún código de ${proposito} a ${celular}`);
    return e.codigo;
  };
  return { app, enviados, ultimoCodigo };
}

/**
 * Cliente HTTP de la web de residentes (spec 020): `Origin` de la web, la cookie `__Host-keyloop-residente` si se da y una IP de
 * cliente. `cookieDe` saca el valor de esa cookie de un `Set-Cookie`.
 */
export function clienteResidenteWeb(app: INestApplication, cookie?: string, ip = '203.0.113.8', origen: string | null = ORIGEN) {
  const base = (m: Metodo, url: string) => {
    let r = request(app.getHttpServer())[m](url).set('X-Forwarded-For', ip);
    if (origen) r = r.set('Origin', origen);
    if (cookie) r = r.set('Cookie', `__Host-keyloop-residente=${cookie}`);
    return r;
  };
  return {
    get: (u: string) => base('get', u),
    post: (u: string, b?: object) => base('post', u).send(b),
    put: (u: string, b?: object) => base('put', u).send(b),
    delete: (u: string) => base('delete', u),
  };
}

/** El valor de la cookie del residente en un `Set-Cookie`, o `undefined`. */
export function cookieResidente(res: { headers: Record<string, unknown> }): string | undefined {
  const lista = ([] as string[]).concat((res.headers['set-cookie'] as string[] | string | undefined) ?? []);
  const c = lista.find((x) => x.startsWith('__Host-keyloop-residente='));
  return c ? decodeURIComponent(c.slice('__Host-keyloop-residente='.length, c.indexOf(';'))) || undefined : undefined;
}

/** Cliente HTTP de la app de residentes: `Authorization: Bearer` y una IP de cliente (X-Forwarded-For) y nada de cookie ni Origin. */
export function clienteResidente(app: INestApplication, token?: string, ip = '203.0.113.7') {
  const base = (m: Metodo, url: string) => {
    let r = request(app.getHttpServer())[m](url).set('X-Forwarded-For', ip);
    if (token) r = r.set('Authorization', `Bearer ${token}`);
    return r;
  };
  return {
    get: (u: string) => base('get', u),
    post: (u: string, b?: object) => base('post', u).send(b),
    put: (u: string, b?: object) => base('put', u).send(b),
    delete: (u: string) => base('delete', u),
  };
}

export const CONTRASENA_F1R = 'demo-f1r-no-real';
const R = '/api/v1/residente';
/** Lo que manda el cliente al aceptar la versión vigente del aviso de privacidad (spec 023). */
export const AVISO_VIGENTE = { version: AVISO_PRIVACIDAD_VIGENTE.version, sha256: AVISO_PRIVACIDAD_VIGENTE.sha256 };
/** Lo que manda el cliente al aceptar la versión vigente de los términos y condiciones del portal (spec 025, T-5). */
export const TERMINOS_VIGENTE = { version: TERMINOS_VIGENTES.version, sha256: TERMINOS_VIGENTES.sha256 };
/** El cuerpo del Pagar (spec 020 F2, T-2b): la aceptación de los términos vigentes. */
export const CUERPO_PAGAR = { terminos: { version: TERMINOS_VIGENTES.version } };

/** Base aislada con F1 + F1-R, app de residentes encendida y una conexión de superusuario para preparar o envejecer datos. */
export async function escenarioResidente(opciones: { pasarela?: PasarelaPagos; medio?: MedioPago; codigoModo?: 'ninguno'; poolMax?: number; hoy?: string } = {}) {
  const base = await baseAislada();
  const ds = crearDs(base.urlApp, 2);
  await ds.initialize();
  await sembrarF1R(ds);
  await ds.destroy();
  const admin = new Client({ connectionString: base.urlAdmin });
  await admin.connect();
  const { app, enviados, ultimoCodigo } = await appResidente(base.urlApp, opciones);
  const ids = idsF1();
  /** Un residente más con ese celular (copia la unidad de Ana), para probar sin pisar a los demás. */
  const nuevoResidente = async (celular: string, nombre = `Residente ${celular}`) => {
    const r = await admin.query(
      `INSERT INTO titulares (empresa_id, privada_id, tipo, nombre, busqueda, unidad_id, celular)
       SELECT empresa_id, privada_id, 'residente', $2, lower($2), unidad_id, $1 FROM titulares WHERE id = $3 RETURNING id`,
      [celular, nombre, ids.titulares.ana],
    );
    return r.rows[0].id as string;
  };
  /**
   * Activa una cuenta nueva por el camino completo (celular, código, verificar, contraseña) y devuelve el token (app). `extra` va en el
   * cuerpo de la contraseña; por omisión acepta el aviso de privacidad (spec 023) y los términos y condiciones (spec 025, T-5) vigentes.
   */
  const activar = async (celular: string, contrasena = 'clave-nueva-123', ip = '203.0.113.50', extra: object = {}) => {
    const c = clienteResidente(app, undefined, ip);
    await c.post(`${R}/acceso/celular`, { celular });
    const { body: v } = await c.post(`${R}/acceso/verificar`, { celular, proposito: 'activar', codigo: ultimoCodigo(celular) });
    const { body: s } = await c.post(`${R}/acceso/contrasena`, { celular, proposito: 'activar', verificacion: v.verificacion, contrasena, avisoPrivacidad: AVISO_VIGENTE, terminos: TERMINOS_VIGENTE, ...extra });
    return s as { token: string; titulares: { id: string }[]; titularActivoId: string | null };
  };
  /** Spec 023: deja aceptada (como superusuario, por la función) esa versión del aviso para la cuenta del celular. */
  const aceptarAviso = (celular: string, version = AVISO_VIGENTE.version, sha = AVISO_VIGENTE.sha256) =>
    admin.query("SELECT residente_aceptar_aviso((SELECT id FROM cuentas_residente WHERE celular = $1), $2, $3, '192.0.2.1', 'app', 'reaceptacion')", [celular, version, sha]);
  /** Spec 025 (T-5): lo mismo con los términos y condiciones. */
  const aceptarTerminos = (celular: string, version = TERMINOS_VIGENTE.version, sha = TERMINOS_VIGENTE.sha256) =>
    admin.query("SELECT residente_aceptar_terminos((SELECT id FROM cuentas_residente WHERE celular = $1), $2, $3, '192.0.2.1', 'app', 'reaceptacion')", [celular, version, sha]);
  // La cuenta sembrada de María ya aceptó los vigentes: las pruebas de antes de la 023 y la 025 la usan sin pasar por las compuertas.
  await aceptarAviso(CELULARES_F1R.maria);
  await aceptarTerminos(CELULARES_F1R.maria);
  return {
    app, base, ids, enviados, ultimoCodigo, admin, nuevoResidente, activar, aceptarAviso, aceptarTerminos,
    api: (token?: string, ip?: string) => clienteResidente(app, token, ip),
    web: (cookie?: string, ip?: string, origen?: string | null) => clienteResidenteWeb(app, cookie, ip, origen),
    /** Hace "viejas" las filas de códigos de un celular (para saltar la espera de 60 s sin esperar). */
    envejecerCodigos: (celular: string, intervalo: string) => admin.query(`UPDATE codigos_residente SET creado_en = creado_en - $2::interval, expira_en = expira_en - $2::interval WHERE celular = $1`, [celular, intervalo]),
    cerrar: async () => {
      await app.close();
      await admin.end();
      await base.destruir();
    },
  };
}
