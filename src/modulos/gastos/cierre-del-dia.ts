import type { EntityManager } from 'typeorm';
import { ErrorApi } from '../../comun/error-api';

/**
 * Candado del cierre del día de una privada (spec 010 D-6, spec 011). Llave única para los dos lados:
 * - todo lo que mueve efectivo (cobro en efectivo, alta y cancelación de un gasto, reembolso, devolución) toma el candado COMPARTIDO (`candadoCierreCompartido`):
 *   entre ellos no se esperan;
 * - el cierre de caja (011) toma el EXCLUSIVO con la misma llave: `SELECT pg_advisory_xact_lock(${LLAVE_CANDADO_CIERRE})`.
 * Así un cierre espera a los gastos en curso y un gasto que llega durante el cierre ve el cierre ya escrito.
 * Ambos son de transacción (`_xact_`): se sueltan solos al terminar.
 */
export const LLAVE_CANDADO_CIERRE = "hashtext('cierre:' || $1::text)";

export async function candadoCierreCompartido(m: EntityManager, privadaId: string): Promise<void> {
  await m.query(`SELECT pg_advisory_xact_lock_shared(${LLAVE_CANDADO_CIERRE})`, [privadaId]);
}

/**
 * El candado EXCLUSIVO del cierre (spec 011, D-7): lo toman cerrar el día, ajustar el saldo (directo, al pedirlo o al aprobarlo) y corregir un corte (spec 057).
 * Va antes de cualquier bloqueo de fila de la transacción, incluida la privada FOR SHARE.
 */
export async function candadoCierreExclusivo(m: EntityManager, privadaId: string): Promise<void> {
  await m.query(`SELECT pg_advisory_xact_lock(${LLAVE_CANDADO_CIERRE})`, [privadaId]);
}

/**
 * Candado EXCLUSIVO de las salidas de efectivo (SCRUM-79): lo toman solo el gasto, la devolución, el sobrante y el reembolso en efectivo, para que dos a la
 * vez no se gasten el mismo dinero (`cierres/efectivo.ts`). Va siempre después de `cierre:` compartido y antes de cualquier bloqueo de fila. Un cobro sin
 * devolución no lo toma: solo aumenta lo que hay y no debe esperar. Cerrar, ajustar y corregir tampoco: `cierre:` exclusivo ya los separa de todos.
 * Quien espera aquí pudo buscar su `Idempotency-Key` antes de que la petición original terminara: después de tomarlo se busca otra vez.
 */
export async function candadoSalidaEfectivo(m: EntityManager, privadaId: string): Promise<void> {
  await m.query("SELECT pg_advisory_xact_lock(hashtext('efectivo:' || $1::text))", [privadaId]);
}

/** ¿El día local `dia` (AAAA-MM-DD) de la privada ya está cerrado (spec 011)? Se llama con el candado compartido tomado. */
export async function diaCerrado(m: EntityManager, privadaId: string, dia: string): Promise<boolean> {
  const [fila]: { x: boolean }[] = await m.query('SELECT EXISTS (SELECT 1 FROM cierres_caja WHERE privada_id = $1 AND fecha = $2::date) AS x', [privadaId, dia]);
  return fila.x;
}

/**
 * El dinero que sale de la caja hoy (un reembolso de la 019, una devolución de la 043) no se registra si el día ya cerró: 409 `DIA_CERRADO`,
 * en efectivo y por transferencia, así que no hay devoluciones posteriores a un cierre. El día es el de `now()` (el `creado_en` de la fila) en
 * la zona de la privada. Se llama con el candado compartido tomado.
 */
export async function exigirCajaAbierta(m: EntityManager, privadaId: string, consecuencia: string): Promise<void> {
  const [{ dia }]: { dia: string }[] = await m.query('SELECT ((now() AT TIME ZONE zona_horaria)::date)::text AS dia FROM privadas WHERE id = $1', [privadaId]);
  if (await diaCerrado(m, privadaId, dia)) throw new ErrorApi(409, 'DIA_CERRADO', `La caja de este día ya se cerró: ${consecuencia}.`, { detalles: { dia } });
}
