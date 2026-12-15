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
 * ¿El día local `dia` (AAAA-MM-DD) de la privada ya está cerrado? Se llama con el candado compartido tomado.
 * Hasta la 011 no existe `cierres_caja` y ningún día está cerrado: la 011 solo cambia el cuerpo por
 * `SELECT EXISTS (SELECT 1 FROM cierres_caja WHERE privada_id = $1 AND fecha = $2::date)`.
 */
export async function diaCerrado(_m: EntityManager, _privadaId: string, _dia: string): Promise<boolean> {
  return false;
}
