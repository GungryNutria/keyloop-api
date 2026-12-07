import { DataSource, EntityManager } from 'typeorm';

/** Contexto de aislamiento de una transacción (ADR 0002). */
export interface ContextoDb {
  /** La empresa de la sesión; nulo = sin contexto de empresa (la RLS no deja ver nada). */
  empresaId: string | null;
  /** Privadas permitidas: todas las de la empresa para el administrador, las asignadas para los demás. */
  privadas: readonly string[];
  /** Privada activa (la que filtran las consultas operativas). */
  privadaId?: string | null;
  rol?: 'administrador' | 'supervisor' | 'cajero' | 'residente';
  /** Solo rol `residente`: el titular que eligió (`app.titular_id`) y su cuenta (`app.cuenta_id`). */
  titularId?: string | null;
  cuentaId?: string | null;
}

/**
 * Corre `fn` dentro de una transacción de un QueryRunner con el contexto puesto con `set_config(..., true)`
 * (equivalente parametrizable de SET LOCAL): Postgres lo borra al hacer commit o rollback, antes de que la
 * conexión vuelva al pool. Siempre hace `release()`.
 */
export async function conContexto<T>(ds: DataSource, ctx: ContextoDb, fn: (manager: EntityManager) => Promise<T>): Promise<T> {
  const qr = ds.createQueryRunner();
  await qr.connect();
  try {
    await qr.startTransaction();
    await qr.query(
      "SELECT set_config('app.empresa_id', $1, true), set_config('app.privadas', $2, true), set_config('app.privada_id', $3, true), set_config('app.rol', $4, true), set_config('app.titular_id', $5, true), set_config('app.cuenta_id', $6, true)",
      [ctx.empresaId ?? '', `{${ctx.privadas.join(',')}}`, ctx.privadaId ?? '', ctx.rol ?? '', ctx.titularId ?? '', ctx.cuentaId ?? ''],
    );
    const resultado = await fn(qr.manager);
    await qr.commitTransaction();
    return resultado;
  } catch (error) {
    if (qr.isTransactionActive) await qr.rollbackTransaction();
    throw error;
  } finally {
    await qr.release();
  }
}
