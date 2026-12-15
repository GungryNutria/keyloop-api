import type { EntityManager } from 'typeorm';

/**
 * Candado del cierre del día de una privada (spec 010 D-6, spec 011). Llave única para los dos lados:
 * - el alta de un gasto (y en la 011 lo que mueva dinero del día) toma el candado COMPARTIDO (`candadoCierreCompartido`);
 * - el cierre de caja (011) toma el EXCLUSIVO con la misma llave: `SELECT pg_advisory_xact_lock(${LLAVE_CANDADO_CIERRE})`.
 * Así un cierre espera a los gastos en curso y un gasto que llega durante el cierre ve el cierre ya escrito.
 * Ambos son de transacción (`_xact_`): se sueltan solos al terminar.
 */
export const LLAVE_CANDADO_CIERRE = "hashtext('cierre:' || $1::text)";

export async function candadoCierreCompartido(m: EntityManager, privadaId: string): Promise<void> {
  await m.query(`SELECT pg_advisory_xact_lock_shared(${LLAVE_CANDADO_CIERRE})`, [privadaId]);
}

/**
 * El candado EXCLUSIVO del cierre (spec 011, D-7): lo toman cerrar el día y ajustar el saldo (directo, al pedirlo o al aprobarlo).
 * Va antes de cualquier bloqueo de fila de la transacción, incluida la privada FOR SHARE.
 */
export async function candadoCierreExclusivo(m: EntityManager, privadaId: string): Promise<void> {
  await m.query(`SELECT pg_advisory_xact_lock(${LLAVE_CANDADO_CIERRE})`, [privadaId]);
}

/** ¿El día local `dia` (AAAA-MM-DD) de la privada ya está cerrado (spec 011)? Se llama con el candado compartido tomado. */
export async function diaCerrado(m: EntityManager, privadaId: string, dia: string): Promise<boolean> {
  const [fila]: { x: boolean }[] = await m.query('SELECT EXISTS (SELECT 1 FROM cierres_caja WHERE privada_id = $1 AND fecha = $2::date) AS x', [privadaId, dia]);
  return fila.x;
}
