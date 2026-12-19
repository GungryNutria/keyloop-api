/**
 * Cliente mínimo de la Cloud API de WhatsApp (Graph API de Meta, sin SDK), compartido por el código del residente
 * (spec 020) y los recordatorios de pago (spec 021). No lanza ni escribe al log: devuelve el resultado y cada
 * llamador decide qué hacer con un fallo (el código lo vuelve 502; el job lo marca fallido o incierto).
 */

/** Lo que el cliente necesita de la config: credenciales, idioma por omisión y versión de la Graph API. */
export interface CredencialesWhatsapp {
  token: string;
  numeroId: string;
  version: string;
}

/** Meta no siempre responde a tiempo; pasado esto, la llamada se corta (en el job, un timeout queda incierto). */
export const TIMEOUT_WHATSAPP_MS = 10_000;

/** `••• ••• 4567`: solo los últimos 4 dígitos (lo que la web muestra y lo único que va al log). */
export function enmascarar(celular: string): string {
  return `••• ••• ${celular.slice(-4)}`;
}

export interface MensajePlantilla {
  /** Destino en E.164 (`+52…`). */
  to: string;
  plantilla: string;
  idioma: string;
  componentes: unknown[];
}

export type ResultadoEnvio =
  | { ok: true; wamid: string | null }
  /** `http`: Meta respondió sin 2xx (`estado` = código HTTP, `metaCodigo` = `error.code` si vino); `timeout` y `red`: sin respuesta. */
  | { ok: false; motivo: 'http' | 'timeout' | 'red'; estado: number | null; metaCodigo: number | null };

/** Manda una plantilla aprobada. Cualquier respuesta que no sea 2xx, un error de red o pasar de 10 s es `ok: false`. */
export async function enviarPlantilla(w: CredencialesWhatsapp, m: MensajePlantilla, pedir: typeof fetch = fetch): Promise<ResultadoEnvio> {
  const cuerpo = {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: m.to,
    type: 'template',
    template: { name: m.plantilla, language: { code: m.idioma }, components: m.componentes },
  };
  try {
    const r = await pedir(`https://graph.facebook.com/${w.version}/${w.numeroId}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${w.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(cuerpo),
      signal: AbortSignal.timeout(TIMEOUT_WHATSAPP_MS),
    });
    // Un 2xx ya es envío aceptado: si el cuerpo no se puede leer, el wamid queda nulo pero no es fallo.
    const json = (await r.json().catch(() => null)) as { messages?: { id?: string }[]; error?: { code?: number } } | null;
    if (r.ok) return { ok: true, wamid: json?.messages?.[0]?.id ?? null };
    return { ok: false, motivo: 'http', estado: r.status, metaCodigo: json?.error?.code ?? null };
  } catch (e) {
    return { ok: false, motivo: (e as Error).name === 'TimeoutError' ? 'timeout' : 'red', estado: null, metaCodigo: null };
  }
}

/** Texto corto del fallo para el log: `400 (meta 131026)`, `503`, `timeout` o `red`. Nunca lleva token, celular ni contenido. */
export function describirFallo(r: Extract<ResultadoEnvio, { ok: false }>): string {
  if (r.motivo !== 'http') return r.motivo;
  return `${r.estado}${r.metaCodigo ? ` (meta ${r.metaCodigo})` : ''}`;
}
