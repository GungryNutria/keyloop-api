/**
 * Términos y condiciones vigentes del portal del residente (spec 025, T-5): se aceptan al activar la cuenta, junto al aviso de privacidad,
 * y otra vez con cada versión nueva (409 `ACEPTAR_TERMINOS`). Misma mecánica que `aviso-privacidad.ts` (spec 023): el texto vive en
 * keyloop-web, un archivo inmutable por versión con su manifiesto, y aquí solo va la versión vigente y el `sha256` de ese archivo (LF, tal
 * cual está en git). El cliente manda la versión y el hash que mostró y la API los compara con estos (409 `TERMINOS_DESACTUALIZADOS`).
 *
 * No son los términos del Pagar (`terminos-pago.ts`, spec 020 F2): esos se aceptan en cada pago y tienen su propia tabla.
 *
 * `borrador`: el texto es provisional.
 */
export interface TerminosCondiciones {
  /** `AAAA-MM-DD`, con sufijo `-n` si sale más de una el mismo día. */
  version: string;
  /** `sha256` en hexadecimal (minúsculas) del archivo Markdown de esa versión. */
  sha256: string;
  borrador: boolean;
}

/**
 * PROVISIONAL: el texto definitivo se publica aparte. Mientras, el hash es el de un archivo cuyo contenido es exactamente `PROVISIONAL` +
 * LF (12 bytes). Se reemplaza aquí (sha256 y `borrador: false`) por el del archivo definitivo de keyloop-web, en el mismo release que
 * la web (la api primero).
 */
export const TERMINOS_VIGENTES: TerminosCondiciones = {
  version: '2026-12-21',
  sha256: 'b866e8056fcf1a92cdcf05917ba0c7bda4b8b51bcf51c8295d060311e8e6decb',
  borrador: true,
};

/** ¿Lo que mostró el cliente es exactamente la versión vigente (versión y hash)? */
export function sonTerminosCondicionesVigentes(mostrado: { version: string; sha256: string }, vigentes: TerminosCondiciones = TERMINOS_VIGENTES): boolean {
  return mostrado.version === vigentes.version && mostrado.sha256 === vigentes.sha256;
}
