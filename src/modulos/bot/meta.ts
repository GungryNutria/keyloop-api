import type { Entrada } from '../../core/bot-conversacion';
import { normalizarCelularMx } from '../../core/contacto';

/** Un mensaje de un residente sacado del webhook de Meta (spec 022). La identidad sale de aquí (firmado por Meta), nunca de n8n (AC-3). */
export interface Entrante {
  wamid: string;
  /** `wa_id` tal cual (`521871…` o `52871…`): a donde se contesta. */
  waId: string;
  /** Los 10 dígitos para buscar al titular; nulo si no es un celular de México. */
  celular: string | null;
  entrada: Entrada;
  /** Para la columna `opcion` de `bot_entrantes`: el id del botón o de la fila; nunca el texto que escribió. */
  opcion: string | null;
}

type Objeto = Record<string, unknown>;
const obj = (x: unknown): Objeto | null => (x !== null && typeof x === 'object' && !Array.isArray(x) ? (x as Objeto) : null);
const arr = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);
const str = (x: unknown): string | null => (typeof x === 'string' && x.length > 0 ? x : null);

function entradaDe(m: Objeto): { entrada: Entrada; opcion: string | null } {
  const tipo = str(m.type);
  if (tipo === 'text') {
    const texto = str(obj(m.text)?.body);
    return texto ? { entrada: { tipo: 'texto', texto }, opcion: null } : { entrada: { tipo: 'otro' }, opcion: null };
  }
  if (tipo === 'interactive') {
    const i = obj(m.interactive);
    const id = str(obj(i?.button_reply)?.id) ?? str(obj(i?.list_reply)?.id);
    return id ? { entrada: { tipo: 'opcion', id }, opcion: id.slice(0, 256) } : { entrada: { tipo: 'otro' }, opcion: null };
  }
  if (tipo === 'button') {
    // Botón de respuesta rápida de una plantilla (los avisos, Q2): el payload es el id de la opción.
    const id = str(obj(m.button)?.payload);
    return id ? { entrada: { tipo: 'opcion', id }, opcion: id.slice(0, 256) } : { entrada: { tipo: 'otro' }, opcion: null };
  }
  return { entrada: { tipo: 'otro' }, opcion: null };
}

/**
 * Los mensajes de residentes de un webhook de WhatsApp Cloud API. Se ignoran los estados (`statuses`: enviado, entregado, leído), los
 * ecos (`smb_message_echoes`, o un mensaje cuyo `from` es el número del negocio) y cualquier `field` que no sea `messages`.
 */
export function entrantesDe(payload: unknown): Entrante[] {
  const p = obj(payload);
  if (!p || p.object !== 'whatsapp_business_account') return [];
  const salida: Entrante[] = [];
  for (const entry of arr(p.entry)) {
    for (const change of arr(obj(entry)?.changes)) {
      const c = obj(change);
      if (c?.field !== 'messages') continue;
      const value = obj(c.value);
      const negocio = str(obj(value?.metadata)?.display_phone_number)?.replace(/\D/g, '') ?? null;
      for (const mensaje of arr(value?.messages)) {
        const m = obj(mensaje);
        const wamid = str(m?.id);
        const waId = str(m?.from);
        if (!m || !wamid || !waId || waId === negocio) continue;
        salida.push({ wamid, waId, celular: normalizarCelularMx(waId), ...entradaDe(m) });
      }
    }
  }
  return salida;
}
