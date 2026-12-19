import { Logger } from '@nestjs/common';
import type { ConfigWhatsapp } from '../../comun/config';
import { ErrorApi } from '../../comun/error-api';
import { describirFallo, enmascarar, enviarPlantilla } from '../../comun/whatsapp';
import { aE164 } from '../../core/contacto';
import type { Proposito } from '../../db/acceso-residente';

// El cliente de Graph vive en comun/whatsapp (spec 021, T-1); se reexporta para no mover a los consumidores del código.
export { enmascarar, TIMEOUT_WHATSAPP_MS } from '../../comun/whatsapp';

/**
 * Manda el código de 6 dígitos al celular (spec 020). Es una función, no una jerarquía: `registro` (dev) o `whatsapp`.
 * Si el proveedor falla, lanza 502 ENVIO_FALLIDO.
 */
export type EnviadorCodigo = (celular: string, proposito: Proposito, codigo: string) => Promise<void>;
export const ENVIADOR_CODIGO = 'ENVIADOR_CODIGO';

const log = new Logger('CodigoResidente');

/** CODIGO_MODO=registro (solo dev): el código va al log de la API, con el celular enmascarado. Producción no arranca con este modo. */
export const enviadorRegistro: EnviadorCodigo = async (celular, proposito, codigo) => {
  log.log(`codigo-residente ${enmascarar(celular)} ${proposito} ${codigo}`);
};

const ENVIO_FALLIDO = () => new ErrorApi(502, 'ENVIO_FALLIDO', 'No pudimos mandar el código por WhatsApp. Intenta de nuevo en unos minutos.');

/**
 * CODIGO_MODO=whatsapp: envoltura de `enviarPlantilla` con la plantilla de autenticación aprobada; el código va en el
 * cuerpo y en el botón de copiar. Cualquier fallo (no 2xx, red o más de 10 s) es 502 ENVIO_FALLIDO. Al log nunca van
 * el token, el código ni el celular completo.
 */
export function enviadorWhatsapp(w: ConfigWhatsapp & { plantilla: string }, pedir: typeof fetch = fetch): EnviadorCodigo {
  return async (celular, proposito, codigo) => {
    const to = aE164(celular);
    if (!to) throw ENVIO_FALLIDO();
    const r = await enviarPlantilla(
      w,
      {
        to,
        plantilla: w.plantilla,
        idioma: w.idioma,
        componentes: [
          { type: 'body', parameters: [{ type: 'text', text: codigo }] },
          { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: codigo }] },
        ],
      },
      pedir,
    );
    if (r.ok) return;
    log.warn(`whatsapp-fallo ${enmascarar(celular)} ${proposito} ${describirFallo(r)}`);
    throw ENVIO_FALLIDO();
  };
}
