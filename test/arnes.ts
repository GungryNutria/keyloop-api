import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomBytes } from 'node:crypto';
import { Client } from 'pg';
import request from 'supertest';
import { DataSource, EntityManager } from 'typeorm';
import { configurarApp } from '../src/app';
import { AppModule } from '../src/app.module';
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
export async function baseAislada(): Promise<{ urlApp: string; urlOwner: string; destruir: () => Promise<void> }> {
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
  return {
    urlApp: url('keyloop_app:app'),
    urlOwner: url('keyloop_owner:owner'),
    destruir: async () => {
      await admin.query(`DROP DATABASE IF EXISTS ${nombre} WITH (FORCE)`);
      await admin.end();
    },
  };
}

export const ORIGEN = 'http://localhost:5173';
export const PASSWORD = 'demo-f1-no-real';

export async function appHttp(urlApp: string): Promise<INestApplication> {
  Object.assign(process.env, { APP_ENV: 'test', DATABASE_URL: urlApp, DATABASE_URL_MIGRACIONES: urlApp, APP_ORIGEN: ORIGEN, KEYLOOP_HOY: '2026-12-05' });
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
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

export async function entrar(app: INestApplication, usuario: string, contrasena = PASSWORD) {
  const res = await cliente(app).post('/api/v1/sesion', { usuario, contrasena });
  const setCookie = (res.headers['set-cookie'] as unknown as string[] | undefined)?.[0];
  return { res, cookie: setCookie?.split(';')[0], setCookie, api: cliente(app, setCookie?.split(';')[0]) };
}

/** App + base aislada + sesiones ya abiertas (con Demo Norte activa) para los usuarios pedidos. */
export async function escenarioHttp(usuarios: string[]) {
  const base = await baseAislada();
  const app = await appHttp(base.urlApp);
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

/** Texto de un PDF generado sin compresión por PDFKit (las cadenas van en hexadecimal). */
export function textoPdf(pdf: Buffer): string {
  const fuente = pdf.toString('latin1');
  return [...fuente.matchAll(/<([0-9a-f]{2,})>/g)].map((m) => Buffer.from(m[1], 'hex').toString('latin1')).join('');
}
