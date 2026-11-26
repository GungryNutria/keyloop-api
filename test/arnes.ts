import { DataSource, EntityManager } from 'typeorm';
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
      "SELECT set_config('app.empresa_id', $1, true), set_config('app.privadas', $2, true), set_config('app.privada_id', $3, true), set_config('app.rol', $4, true)",
      [ctx.empresaId ?? '', `{${ctx.privadas.join(',')}}`, ctx.privadaId ?? '', ctx.rol ?? ''],
    );
    return await fn(qr.manager);
  } finally {
    if (qr.isTransactionActive) await qr.rollbackTransaction();
    await qr.release();
  }
}
