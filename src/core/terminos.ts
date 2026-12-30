/**
 * Términos y condiciones vigentes del portal del residente (spec 025, T-5): se aceptan al activar la cuenta, junto al aviso de privacidad,
 * y otra vez con cada versión nueva (409 `ACEPTAR_TERMINOS`). Misma mecánica que `aviso-privacidad.ts` (spec 023): el texto vive en
 * keyloop-web, un archivo inmutable por versión con su manifiesto; aquí van la versión vigente, el `sha256` de ese archivo (LF, tal cual está
 * en git) y su copia idéntica, `src/legal/terminos/<version>.md`, que sirve `GET /residente/documentos` (spec 055). El cliente manda la versión y el hash que mostró y la API los compara con estos (409 `TERMINOS_DESACTUALIZADOS`).
 *
 * El Pagar (spec 020 F2, T-2b) usa estos mismos términos (desde el seguimiento de la 025 ya no hay un texto aparte del pago): cada pago
 * guarda su propia evidencia en `pagos_terminos_aceptaciones`, con la versión y el hash de aquí.
 *
 * La identidad de una aceptación es la **versión**: la evidencia es única por (cuenta, versión) y la compuerta solo compara la versión. Por
 * eso un texto distinto siempre es una **versión nueva** (archivo nuevo en la web y este cambio), nunca otro hash para una versión ya
 * publicada: quien aceptó la versión anterior no volvería a aceptar.
 *
 * `borrador`: el texto es provisional. Producción con el portal encendido no arranca con un borrador (`comun/config.ts`).
 */
export interface TerminosCondiciones {
  /** `AAAA-MM-DD`, con sufijo `-n` si sale más de una el mismo día. */
  version: string;
  /** `sha256` en hexadecimal (minúsculas) del archivo Markdown de esa versión. */
  sha256: string;
  borrador: boolean;
}

/** Versión del texto provisional: el definitivo nunca puede publicarse con ella (ver arriba). */
export const VERSION_TERMINOS_PROVISIONAL = '2026-12-21';

/**
 * PROVISIONAL: el texto definitivo se publica aparte. Mientras, el hash es el de un archivo cuyo contenido es exactamente `PROVISIONAL` +
 * LF (12 bytes). Para publicar el definitivo: una **versión nueva** (la fecha de publicación, distinta de `2026-12-21`), su archivo y su
 * línea en el manifiesto de keyloop-web, y aquí su copia en `src/legal/terminos` y esa versión con su sha256 y `borrador: false`, en el mismo release que la web (la api
 * primero). Todas las cuentas volverán a aceptar (409 `ACEPTAR_TERMINOS`).
 */
export const TERMINOS_VIGENTES: TerminosCondiciones = {
  version: VERSION_TERMINOS_PROVISIONAL,
  sha256: 'b866e8056fcf1a92cdcf05917ba0c7bda4b8b51bcf51c8295d060311e8e6decb',
  borrador: true,
};

/**
 * ¿La versión que mostró el cliente es la vigente? Para el Pagar (spec 025, seguimiento): la casilla de pago acepta estos mismos términos
 * y el cliente manda solo la versión; el hash de la evidencia sale de `TERMINOS_VIGENTES`, nunca del cliente.
 */
export function esVersionTerminosVigente(version: string, vigentes: TerminosCondiciones = TERMINOS_VIGENTES): boolean {
  return version === vigentes.version;
}

/** ¿Lo que mostró el cliente es exactamente la versión vigente (versión y hash)? */
export function sonTerminosCondicionesVigentes(mostrado: { version: string; sha256: string }, vigentes: TerminosCondiciones = TERMINOS_VIGENTES): boolean {
  return mostrado.version === vigentes.version && mostrado.sha256 === vigentes.sha256;
}
