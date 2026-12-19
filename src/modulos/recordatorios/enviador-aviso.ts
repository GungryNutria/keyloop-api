import { Logger } from '@nestjs/common';
import type { Config } from '../../comun/config';
import { enmascarar, enviarPlantilla, ResultadoEnvio } from '../../comun/whatsapp';
import { aE164 } from '../../core/contacto';

/** Aviso 1 (`vence`: TAG o casa por vencer) y aviso 2 (`plazo`: moroso dentro del plazo), spec 021. */
export type TipoAviso = 'vence' | 'plazo';

/**
 * La plantilla que sale. El aviso 1 usa una de dos (spec 022, T-1b, decisión del Chief):
 * - `vence` (`aviso_vencimiento`): el total es solo lo que vence. Variables: privada, vence, último día para pagar, total.
 * - `vence_con_adeudo` (`aviso_vencimiento_con_adeudo`): el aviso 1 también cobra lo vencido de otros TAGs del titular (MOROSO o
 *   SUSPENDER), así que no dice "puedes pagar hasta" (esa fecha es de lo que vence, no de lo vencido). Variables, en orden:
 *   {{1}} privada, {{2}} de qué TAGs es el pago ("del TAG 20000003", "de los TAGs 20000001 y 20000002"), {{3}} vence, {{4}} lo vencido,
 *   {{5}} total. Cuerpo propuesto para Meta (no empieza ni termina con variable; mismos botones que `aviso_vencimiento`):
 *   "Aviso de pago de *{{1}}*.

Tu pago {{2}} vence el *{{3}}*. Además tienes *{{4}}* vencido. Total a pagar: *{{5}}*.

Paga en caja
 *   o por transferencia aquí."
 * - `plazo` (aviso 2): privada, vence, último día, total.
 */
export type PlantillaAviso = TipoAviso | 'vence_con_adeudo';

export interface Aviso {
  celular: string;
  tipo: PlantillaAviso;
  /** Variables del cuerpo de la plantilla, en orden. */
  parametros: string[];
}

/** El resultado de Graph, o `celular` si el número no se puede llevar a E.164 (no se llamó a Meta). */
export type ResultadoAviso = ResultadoEnvio | { ok: false; motivo: 'celular'; estado: null; metaCodigo: null };

/** Puerto del job de recordatorios (spec 021): `registro` (dev) o `whatsapp`, según RECORDATORIOS_MODO. Nunca lanza por un fallo del proveedor. */
export type EnviadorAviso = (aviso: Aviso) => Promise<ResultadoAviso>;
export const ENVIADOR_AVISO = 'ENVIADOR_AVISO';

const log = new Logger('Recordatorios');

/** RECORDATORIOS_MODO=registro (solo dev): el aviso va al log con el celular enmascarado. Producción no arranca con este modo. */
export const avisoRegistro: EnviadorAviso = async ({ celular, tipo, parametros }) => {
  log.log(`aviso-recordatorio ${enmascarar(celular)} ${tipo} ${parametros.join(' | ')}`);
  return { ok: true, wamid: null };
};

/** RECORDATORIOS_MODO=whatsapp: la plantilla de utilidad del tipo, con los parámetros en el cuerpo. */
export function avisoWhatsapp(
  w: NonNullable<Config['whatsapp']>,
  plantillas: Record<PlantillaAviso, string>,
  pedir: typeof fetch = fetch,
): EnviadorAviso {
  return async ({ celular, tipo, parametros }) => {
    const to = aE164(celular);
    if (!to) return { ok: false, motivo: 'celular', estado: null, metaCodigo: null };
    return enviarPlantilla(
      w,
      {
        to,
        plantilla: plantillas[tipo],
        idioma: w.idioma,
        componentes: [{ type: 'body', parameters: parametros.map((text) => ({ type: 'text', text })) }],
      },
      pedir,
    );
  };
}

/** Elige el enviador por RECORDATORIOS_MODO. Con el modo `apagado` no hay a quién mandar: llamarlo es un error de programación. */
export function enviadorAvisoPara(c: Config): EnviadorAviso {
  const r = c.recordatorios;
  if (r.modo === 'registro') return avisoRegistro;
  if (r.modo === 'whatsapp') {
    if (!c.whatsapp || !r.plantillaVence || !r.plantillaVenceConAdeudo || !r.plantillaPlazo) throw new Error('RECORDATORIOS_MODO=whatsapp exige WHATSAPP_TOKEN, WHATSAPP_NUMERO_ID y las plantillas de aviso.');
    return avisoWhatsapp(c.whatsapp, { vence: r.plantillaVence, vence_con_adeudo: r.plantillaVenceConAdeudo, plazo: r.plantillaPlazo });
  }
  return async () => {
    throw new Error('Los recordatorios están apagados (RECORDATORIOS_MODO).');
  };
}
