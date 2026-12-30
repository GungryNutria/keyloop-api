import type { EntityManager } from 'typeorm';
import { ErrorApi } from '../../comun/error-api';
import { sumarDias, type Fecha } from '../../core/meses';
import type { Rol } from '../../core/matriz';
import { CajaInicial, CierreCaja } from '../../db/entidades';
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
/** SCRUM-82: sin cortes todavía no hay «Meter o quitar dinero hoy»; se vuelve a contar en Configuración. */
const MENSAJE_SIN_CORTES: Record<SalidaDeEfectivo, string> = {
  gasto: 'No hay suficiente efectivo en la caja para este gasto. Un administrador puede volver a contar la caja en Configuración › Caja.',
  devolucion: 'No hay suficiente efectivo en la caja para devolver esta cantidad. Devuélvela por transferencia o pide a un administrador que vuelva a contar la caja en Configuración › Caja.',
};

const SIN_CONFIGURAR: Record<SalidaDeEfectivo | 'corte', string> = {
  corte: 'Antes del primer corte, un administrador tiene que configurar con cuánto dinero empieza la caja, en Configuración › Caja.',
  gasto: 'Antes de registrar gastos, un administrador tiene que configurar con cuánto dinero empieza la caja, en Configuración › Caja.',
  devolucion: 'Para devolver en efectivo, un administrador tiene que configurar antes con cuánto dinero empieza la caja, en Configuración › Caja. También puedes devolver por transferencia.',
};
/** SCRUM-82: la privada no tiene cortes ni caja inicial. Se detienen el corte y todo lo que saca efectivo; una web de antes muestra el mensaje tal cual. */
export const CAJA_SIN_CONFIGURAR = (que: SalidaDeEfectivo | 'corte') => new ErrorApi(422, 'CAJA_SIN_CONFIGURAR', SIN_CONFIGURAR[que]);

/** El día de hoy según el reloj de la base, en la zona de la privada. No es `KEYLOOP_HOY`: los movimientos se guardan con la hora real. */
export async function hoyDeLaBase(m: EntityManager, privadaId: string): Promise<{ tz: string; hoy: Fecha }> {
  const [dia]: { tz: string; hoy: Fecha }[] = await m.query('SELECT zona_horaria AS tz, ((clock_timestamp() AT TIME ZONE zona_horaria)::date)::text AS hoy FROM privadas WHERE id = $1', [privadaId]);
  return dia;
}

/** SCRUM-82: el dinero con el que empezó la caja; nulo si nadie lo ha configurado (también en una privada con cortes de antes). */
export const cajaInicialDe = (m: EntityManager, privadaId: string): Promise<CajaInicial | null> => m.findOneBy(CajaInicial, { privadaId });

/**
 * Lo que hay en la caja: el saldo a continuar del último corte (con ajuste y corrección) y lo que se movió en efectivo desde entonces; con el día abierto,
 * lo mismo que «Esperado en caja». Sin cortes, desde la caja inicial de Configuración (`cierreFecha` nulo); sin ninguno de los dos, nulo.
 */
export async function efectivoEnCaja(m: EntityManager, privadaId: string): Promise<{ centavos: number; cierreFecha: Fecha | null } | null> {
  const ultimo = await m.findOne(CierreCaja, { where: { privadaId }, order: { fecha: 'DESC' } });
  const inicial = ultimo ? null : await cajaInicialDe(m, privadaId);
  const desde = ultimo ? { fecha: ultimo.fecha, centavos: ultimo.saldoAContinuarCentavos } : inicial && { fecha: sumarDias(inicial.fecha, -1), centavos: inicial.saldoInicialCentavos };
  if (!desde) return null;
  const { tz, hoy } = await hoyDeLaBase(m, privadaId);
  return { centavos: desde.centavos + (await netoEntre(m, privadaId, tz, desde.fecha, hoy)), cierreFecha: ultimo?.fecha ?? null };
}

/** 422 `CAJA_SIN_CONFIGURAR` sin cortes ni caja inicial; 422 `EFECTIVO_INSUFICIENTE` si la salida dejaría la caja en negativo; dejarla en $0 se permite. La cifra va en `detalles` y nunca al cajero. */
export async function exigirEfectivoEnCaja(m: EntityManager, privadaId: string, salida: { montoCentavos: number; rol: Rol | null; tipo: SalidaDeEfectivo }): Promise<void> {
  const caja = await efectivoEnCaja(m, privadaId);
  // SCRUM-82: sin cortes ni caja inicial no se sabe cuánto hay, así que no sale efectivo. Los cobros no pasan por aquí.
  if (caja === null) throw CAJA_SIN_CONFIGURAR(salida.tipo);
  if (salida.montoCentavos <= caja.centavos) return;
  throw new ErrorApi(422, 'EFECTIVO_INSUFICIENTE', (caja.cierreFecha ? MENSAJE : MENSAJE_SIN_CORTES)[salida.tipo], salida.rol === 'supervisor' || salida.rol === 'administrador'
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
