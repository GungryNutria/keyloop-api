import { DataSource, EntityManager } from 'typeorm';

/** Contexto de aislamiento de una transacción (ADR 0002). */
export interface ContextoDb {
  /** La empresa de la sesión; nulo = sin contexto de empresa (la RLS no deja ver nada). */
  empresaId: string | null;
  /** Privadas permitidas: todas las de la empresa para el administrador, las asignadas para los demás. */
  privadas: readonly string[];
  /** Privada activa (la que filtran las consultas operativas). */
  privadaId?: string | null;
  /**
   * `sistema` (spec 020): lectura de toda una privada a nombre de un residente (su adeudo y el PDF de sus tickets), siempre en una
   * transacción READ ONLY. Los ids que recibe salen de lo que ya verificó la RLS del residente.
   * `tarea` (spec 021): la tarea programada de recordatorios escribiendo en una privada (sus envíos, su corrida y la bitácora); sin sesión.
   * `pasarela` (spec 020 F2): la confirmación de un pago en línea escribiendo en una privada (el ticket y su bitácora); sin sesión.
   * `firma` (spec 045, G5; también el pre-registro de la 051): la página pública donde una persona firma o llena su alta en su celular; sin sesión, solo la privada de su código.
   */
  rol?: 'administrador' | 'supervisor' | 'cajero' | 'residente' | 'sistema' | 'tarea' | 'pasarela' | 'firma';
  /** Solo rol `residente`: el titular que eligió (`app.titular_id`) y su cuenta (`app.cuenta_id`). */
  titularId?: string | null;
  cuentaId?: string | null;
}

/** El contexto de sistema: una empresa y una de sus privadas (spec 020). */
export interface ContextoSistema {
  empresaId: string;
  privadaId: string;
}

/** Quién firma lo que escribe el sistema sin usuario (`tickets.autor_sistema`, `bitacora.autor_sistema`; spec 020 F2). */
export type AutorSistema = 'pasarela';

/** El contexto de escritura del sistema: una privada y el autor de lo que escribe (spec 020 F2). */
export interface ContextoAutorSistema extends ContextoSistema {
  autor: AutorSistema;
}

const FIJAR =
  "SELECT set_config('app.empresa_id', $1, true), set_config('app.privadas', $2, true), set_config('app.privada_id', $3, true), set_config('app.rol', $4, true), set_config('app.titular_id', $5, true), set_config('app.cuenta_id', $6, true)";
const LEER =
  "SELECT current_setting('app.empresa_id', true) AS e, current_setting('app.privadas', true) AS ps, current_setting('app.privada_id', true) AS p, current_setting('app.rol', true) AS r, current_setting('app.titular_id', true) AS t, current_setting('app.cuenta_id', true) AS c";

function valores(ctx: ContextoDb): string[] {
  return [ctx.empresaId ?? '', `{${ctx.privadas.join(',')}}`, ctx.privadaId ?? '', ctx.rol ?? '', ctx.titularId ?? '', ctx.cuentaId ?? ''];
}

/** Pone el contexto con `set_config(..., true)` (SET LOCAL). El rol `sistema` deja antes la transacción en solo lectura. */
async function fijarContexto(m: EntityManager, ctx: ContextoDb): Promise<void> {
  // Pasar de lectura-escritura a solo lectura se permite a mitad de una transacción; el regreso no (Postgres lo rechaza).
  if (ctx.rol === 'sistema') await m.query('SET TRANSACTION READ ONLY');
  await m.query(FIJAR, valores(ctx));
}

/**
 * Spec 021: pasa la transacción en curso al contexto dado, sin regresar el anterior. Un solo uso: `AccesoResidenteDb#fijarContrasena`
 * (al activar la cuenta, el consentimiento con el rol `residente` de cada titular que ve). No usarlo en una transacción que después deba
 * volver al contexto previo: para eso está `conContextoSistema`.
 */
export function cambiarContexto(m: EntityManager, ctx: ContextoDb): Promise<void> {
  return fijarContexto(m, ctx);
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
    await fijarContexto(qr.manager, ctx);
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

/**
 * Spec 020: cambia la transacción en curso (la de la petición, ya dentro de `conContexto`) al rol `sistema` de esa privada, corre `fn`
 * y regresa el contexto anterior. La transacción queda READ ONLY hasta su fin, también después de `fn`: el contexto de sistema ve toda la
 * privada, así que nada de lo que siga en la petición puede escribir. Va en la misma conexión a propósito: abrir otra mientras la
 * petición retiene la suya puede agotar el pool con varias peticiones a la vez.
 */
export function conContextoSistema<T>(m: EntityManager, ctx: ContextoSistema, fn: () => Promise<T>): Promise<T> {
  return conContextoTemporal(m, { empresaId: ctx.empresaId, privadas: [ctx.privadaId], privadaId: ctx.privadaId, rol: 'sistema' }, fn);
}

/**
 * Spec 020 F2: como `conContextoSistema`, pero con el rol `pasarela` de esa privada y en lectura y escritura (la RLS OPERATIVA, como
 * `tarea`): la confirmación de un pago en línea crea ahí el ticket. No es READ ONLY y sí bloquea filas.
 */
export function conContextoAutorSistema<T>(m: EntityManager, ctx: ContextoAutorSistema, fn: () => Promise<T>): Promise<T> {
  return conContextoTemporal(m, { empresaId: ctx.empresaId, privadas: [ctx.privadaId], privadaId: ctx.privadaId, rol: ctx.autor }, fn);
}

/** Cambia la transacción en curso a `ctx`, corre `fn` y regresa el contexto anterior (el READ ONLY de `sistema` no se regresa). */
async function conContextoTemporal<T>(m: EntityManager, ctx: ContextoDb, fn: () => Promise<T>): Promise<T> {
  const [previo]: { e: string | null; ps: string | null; p: string | null; r: string | null; t: string | null; c: string | null }[] = await m.query(LEER);
  const restaurar = () => m.query(FIJAR, [previo.e ?? '', previo.ps ?? '', previo.p ?? '', previo.r ?? '', previo.t ?? '', previo.c ?? '']);
  await fijarContexto(m, ctx);
  let resultado: T;
  try {
    resultado = await fn();
  } catch (error) {
    // Si el error abortó la transacción, restaurar también falla: se revierte entera y lo que importa es el error original.
    await restaurar().catch(() => undefined);
    throw error;
  }
  await restaurar();
  return resultado;
}
