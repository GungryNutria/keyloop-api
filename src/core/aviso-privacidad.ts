/**
 * Aviso de privacidad vigente del portal del residente (spec 023, R-5, Q1 ⭐ A).
 *
 * El texto vive en keyloop-web, un archivo inmutable por versión: `src/residente/aviso-privacidad/versiones/<version>.md`,
 * con su manifiesto `versiones.ts`. Aquí solo va la versión vigente y el `sha256` de ese archivo (LF, tal cual está en git):
 * el cliente manda la versión y el hash que mostró y la API los compara con estos (409 `AVISO_DESACTUALIZADO` si no coinciden).
 * Una versión nueva es un archivo nuevo en la web, su línea en el manifiesto y este cambio, en el mismo release (la api primero).
 *
 * `borrador`: el texto es provisional. Producción con el portal encendido no arranca con un borrador (`comun/config.ts`).
 */
export interface AvisoPrivacidad {
  /** `AAAA-MM-DD`, con sufijo `-n` si sale más de una el mismo día. */
  version: string;
  /** `sha256` en hexadecimal (minúsculas) del archivo Markdown de esa versión. */
  sha256: string;
  borrador: boolean;
}

export const VERSION_AVISO = /^[0-9]{4}-[0-9]{2}-[0-9]{2}(-[0-9]+)?$/;
export const SHA256_HEX = /^[0-9a-f]{64}$/;

/** Texto provisional (encabezados del art. 15 LFPDPPP y la marca BORRADOR); el real llega en la T-4. */
export const AVISO_PRIVACIDAD_VIGENTE: AvisoPrivacidad = {
  version: '2026-12-19',
  sha256: '0223e965f309704b6189262c7e7ea3817690d1f49016d57be285951c637e8324',
  borrador: true,
};

/** ¿Lo que mostró el cliente es exactamente la versión vigente (versión y hash)? */
export function esAvisoVigente(mostrado: { version: string; sha256: string }, vigente: AvisoPrivacidad = AVISO_PRIVACIDAD_VIGENTE): boolean {
  return mostrado.version === vigente.version && mostrado.sha256 === vigente.sha256;
}
