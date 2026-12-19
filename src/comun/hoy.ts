import type { Fecha } from '../core/meses';

/** "Hoy" en la zona de la privada. Fuera de producción acepta `KEYLOOP_HOY` (fecha fija para F1); en producción la config la ignora. */
export function hoyEnZona(zonaHoraria: string, keyloopHoy?: string): Fecha {
  return keyloopHoy ?? new Date().toLocaleDateString('en-CA', { timeZone: zonaHoraria });
}

/** La hora (0 a 23) en la zona de la privada: la tarea de recordatorios (spec 021) solo envía a partir de la hora configurada. */
export function horaEnZona(zonaHoraria: string, ahora: Date = new Date()): number {
  return Number(new Intl.DateTimeFormat('en-US', { timeZone: zonaHoraria, hour: 'numeric', hourCycle: 'h23' }).format(ahora));
}
