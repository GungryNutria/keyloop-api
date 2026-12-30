/**
 * Aviso de privacidad vigente del portal del residente (spec 023, R-5, Q1 ⭐ A).
 *
 * El texto vive en keyloop-web, un archivo inmutable por versión: `src/residente/aviso-privacidad/versiones/<version>.md`,
 * con su manifiesto `versiones.ts`. Aquí van la versión vigente, el `sha256` de ese archivo (LF, tal cual está en git) y su
 * copia idéntica, `src/legal/aviso_privacidad/<version>.md`, que sirve `GET /residente/documentos` (spec 055):
 * el cliente manda la versión y el hash que mostró y la API los compara con estos (409 `AVISO_DESACTUALIZADO` si no coinciden).
 * Una versión nueva es un archivo nuevo en la web, su línea en el manifiesto y, aquí, su copia y este cambio, en el mismo release (la api primero).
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

/** Texto definitivo de InnovAccess (spec 023, T-4). La `2026-12-19` (borrador) queda en el historial de la web; la `2026-12-20`, también en `src/legal`. */
export const AVISO_PRIVACIDAD_VIGENTE: AvisoPrivacidad = {
  version: '2026-12-29',
  sha256: 'befd0db79bc6455b4b85a7323ec482d478ba4ef05cafa30c4d2595fda364160e',
  borrador: false,
};

/** ¿Lo que mostró el cliente es exactamente la versión vigente (versión y hash)? */
export function esAvisoVigente(mostrado: { version: string; sha256: string }, vigente: AvisoPrivacidad = AVISO_PRIVACIDAD_VIGENTE): boolean {
  return mostrado.version === vigente.version && mostrado.sha256 === vigente.sha256;
}
