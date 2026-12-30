import type { EntityManager } from 'typeorm';
import { ErrorApi } from '../../comun/error-api';
import type { Fecha } from '../../core/meses';
import type { Rol } from '../../core/matriz';
import { CierreCaja } from '../../db/entidades';
import { netoEntre } from './movimientos';

/**
 * SCRUM-79: la caja no puede quedar en negativo. Toda salida de efectivo pasa por aquí con los candados `cierre:` y `efectivo:` tomados
 * (`gastos/cierre-del-dia.ts`), después de `DIA_CERRADO` y antes de escribir.
 */
export type SalidaDeEfectivo = 'gasto' | 'devolucion';

const MENSAJE: Record<SalidaDeEfectivo, string> = {
  gasto: 'No hay suficiente efectivo en la caja para este gasto. Un administrador puede meter dinero con «Meter o quitar dinero hoy».',
  devolucion: 'No hay suficiente efectivo en la caja para devolver esta cantidad. Devuélvela por transferencia o pide a un administrador que meta dinero con «Meter o quitar dinero hoy».',
};

/**
 * Lo que hay en la caja: el saldo a continuar del último corte (con ajuste y corrección) y lo que se movió en efectivo desde entonces; con el día abierto,
 * lo mismo que «Esperado en caja». Nulo si la privada nunca ha hecho un corte. «Hoy» es el reloj de la base y no `KEYLOOP_HOY`: los movimientos
 * se guardan con la hora real.
 */
export async function efectivoEnCaja(m: EntityManager, privadaId: string): Promise<{ centavos: number; cierreFecha: Fecha } | null> {
  const ultimo = await m.findOne(CierreCaja, { where: { privadaId }, order: { fecha: 'DESC' } });
  if (!ultimo) return null;
  const [{ tz, hoy }]: { tz: string; hoy: Fecha }[] = await m.query('SELECT zona_horaria AS tz, ((clock_timestamp() AT TIME ZONE zona_horaria)::date)::text AS hoy FROM privadas WHERE id = $1', [privadaId]);
  return { centavos: ultimo.saldoAContinuarCentavos + (await netoEntre(m, privadaId, tz, ultimo.fecha, hoy)), cierreFecha: ultimo.fecha };
}

/** 422 `EFECTIVO_INSUFICIENTE` si la salida dejaría la caja en negativo; dejarla en $0 se permite. La cifra va en `detalles` y nunca al cajero. */
export async function exigirEfectivoEnCaja(m: EntityManager, privadaId: string, salida: { montoCentavos: number; rol: Rol | null; tipo: SalidaDeEfectivo }): Promise<void> {
  const caja = await efectivoEnCaja(m, privadaId);
  // Decisión A (SCRUM-79): sin ningún corte no se sabe con cuánto empezó la caja, así que no se bloquea. Es el único lugar donde se decide.
  if (caja === null) return;
  if (salida.montoCentavos <= caja.centavos) return;
  throw new ErrorApi(422, 'EFECTIVO_INSUFICIENTE', MENSAJE[salida.tipo], salida.rol === 'supervisor' || salida.rol === 'administrador'
    ? { detalles: { maximoCentavos: Math.max(0, caja.centavos), cierreFecha: caja.cierreFecha } }
    : {});
}

/**
 * Cerrar un día atrasado tampoco deja la caja en negativo: el saldo que queda tiene que alcanzar para lo que ya salió después de ese día. Con el
 * candado `cierre:` exclusivo. No atora: quien cuenta también tiene enfrente lo de los días que siguen (`efectivoPosteriorCentavos`).
 */
export async function exigirCierreSinNegativo(m: EntityManager, privadaId: string, cierre: { fecha: Fecha; saldoAContinuarCentavos: number }, dia: { tz: string; hoy: Fecha }): Promise<void> {
  if (cierre.saldoAContinuarCentavos + (await netoEntre(m, privadaId, dia.tz, cierre.fecha, dia.hoy)) >= 0) return;
  throw new ErrorApi(422, 'EFECTIVO_INSUFICIENTE', 'Este corte dejaría la caja en negativo: después de ese día ya salió más efectivo del que entró. Revisa lo contado y el retiro.');
}
