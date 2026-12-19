import { describirFallo } from '../../comun/whatsapp';
import type { ResultadoAviso } from './enviador-aviso';

/** Intentos por aviso: el primero y hasta dos reintentos de un `fallido`, uno por corrida (cada hora). */
export const MAX_INTENTOS = 3;

/** Lo que queda de un envío después de llamar a Meta (spec 021, garantía "como máximo una vez"). */
export interface Desenlace {
  estado: 'enviado' | 'fallido' | 'incierto';
  wamid: string | null;
  /** Texto corto para el resumen y la bitácora: `400 (meta 131026)`, `429`, `timeout`, `red`, `celular`. Nunca datos del mensaje. */
  error: string | null;
  /** Meta pidió bajar el ritmo (429 o 130429): la corrida se detiene y se retoma en la siguiente hora. */
  pausar: boolean;
  /** No tiene caso reintentar (el celular no se puede llevar a E.164). */
  agotado: boolean;
}

/** 429 de HTTP o el código 130429 de Meta (límite de rendimiento del número). */
export function esLimiteMeta(r: ResultadoAviso): boolean {
  return !r.ok && r.motivo === 'http' && (r.estado === 429 || r.metaCodigo === 130429);
}

/**
 * - 2xx: `enviado`.
 * - Timeout o error de red: `incierto` (Meta pudo haberlo recibido) y nunca se reintenta, para no mandarlo dos veces.
 * - Cualquier otra respuesta de Meta: `fallido`, que se reintenta en otra corrida hasta `MAX_INTENTOS`; con 429/130429 además se pausa.
 * - Celular inválido: `fallido` sin reintento.
 */
export function desenlace(r: ResultadoAviso): Desenlace {
  if (r.ok) return { estado: 'enviado', wamid: r.wamid, error: null, pausar: false, agotado: false };
  if (r.motivo === 'celular') return { estado: 'fallido', wamid: null, error: 'celular', pausar: false, agotado: true };
  if (r.motivo === 'timeout' || r.motivo === 'red') return { estado: 'incierto', wamid: null, error: r.motivo, pausar: false, agotado: true };
  return { estado: 'fallido', wamid: null, error: describirFallo(r), pausar: esLimiteMeta(r), agotado: false };
}
