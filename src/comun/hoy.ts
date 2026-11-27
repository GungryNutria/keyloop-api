import type { Fecha } from '../core/meses';

/** "Hoy" en la zona de la privada. Fuera de producción acepta `KEYLOOP_HOY` (fecha fija para F1); en producción la config la ignora. */
export function hoyEnZona(zonaHoraria: string, keyloopHoy?: string): Fecha {
  return keyloopHoy ?? new Date().toLocaleDateString('en-CA', { timeZone: zonaHoraria });
}
