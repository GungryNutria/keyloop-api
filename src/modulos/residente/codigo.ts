import { Logger } from '@nestjs/common';
import type { ConfigWhatsapp } from '../../comun/config';
import { ErrorApi } from '../../comun/error-api';
import { aE164 } from '../../core/contacto';
import type { Proposito } from '../../db/acceso-residente';

/**
 * Manda el código de 6 dígitos al celular (spec 020). Es una función, no una jerarquía: `registro` (dev) o `whatsapp`.
 * Si el proveedor falla, lanza 502 ENVIO_FALLIDO.
 */
export type EnviadorCodigo = (celular: string, proposito: Proposito, codigo: string) => Promise<void>;
export const ENVIADOR_CODIGO = 'ENVIADOR_CODIGO';

/** `••• ••• 4567`: solo los últimos 4 dígitos (lo que la web muestra y lo único que va al log). */
export function enmascarar(celular: string): string {
  return `••• ••• ${celular.slice(-4)}`;
}

const log = new Logger('CodigoResidente');

/** CODIGO_MODO=registro (solo dev): el código va al log de la API, con el celular enmascarado. Producción no arranca con este modo. */
export const enviadorRegistro: EnviadorCodigo = async (celular, proposito, codigo) => {
  log.log(`codigo-residente ${enmascarar(celular)} ${proposito} ${codigo}`);
};

/** Meta no siempre responde a tiempo; pasado esto, la petición del residente no se queda colgada. */
export const TIMEOUT_WHATSAPP_MS = 10_000;

const ENVIO_FALLIDO = () => new ErrorApi(502, 'ENVIO_FALLIDO', 'No pudimos mandar el código por WhatsApp. Intenta de nuevo en unos minutos.');

/**
 * CODIGO_MODO=whatsapp: la Cloud API de Meta (Graph API, sin SDK) con la plantilla de autenticación aprobada; el código
 * va en el cuerpo y en el botón de copiar. Cualquier respuesta que no sea 2xx, un error de red o pasar de 10 s es
 * 502 ENVIO_FALLIDO. Al log nunca van el token, el código ni el celular completo.
 */
export function enviadorWhatsapp(w: ConfigWhatsapp, pedir: typeof fetch = fetch): EnviadorCodigo {
  const url = `https://graph.facebook.com/${w.version}/${w.numeroId}/messages`;
  return async (celular, proposito, codigo) => {
    const to = aE164(celular);
    if (!to) throw ENVIO_FALLIDO();
    const cuerpo = {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to,
      type: 'template',
      template: {
        name: w.plantilla,
        language: { code: w.idioma },
        components: [
          { type: 'body', parameters: [{ type: 'text', text: codigo }] },
          { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: codigo }] },
        ],
      },
    };
    let estado: string;
    try {
      const r = await pedir(url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${w.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(cuerpo),
        signal: AbortSignal.timeout(TIMEOUT_WHATSAPP_MS),
      });
      if (r.ok) return;
      const error = ((await r.json().catch(() => null)) as { error?: { code?: number } } | null)?.error;
      estado = `${r.status}${error?.code ? ` (meta ${error.code})` : ''}`;
    } catch (e) {
      estado = (e as Error).name === 'TimeoutError' ? 'timeout' : 'red';
    }
    log.warn(`whatsapp-fallo ${enmascarar(celular)} ${proposito} ${estado}`);
    throw ENVIO_FALLIDO();
  };
}
