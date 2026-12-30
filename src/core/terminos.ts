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

/** Versión del texto provisional (un archivo con exactamente `PROVISIONAL` + LF), ya publicada: el definitivo nunca puede usarla (ver arriba). */
export const VERSION_TERMINOS_PROVISIONAL = '2026-12-21';

/** Texto definitivo de InnovAccess (spec 055), el primero. Quien aceptó la provisional vuelve a aceptar (409 `ACEPTAR_TERMINOS`). */
export const TERMINOS_VIGENTES: TerminosCondiciones = {
  version: '2026-12-29',
  sha256: '4a77726db7ca5e47bece4befcba7f955d1aa217676452b31e6ca716c3e603b3c',
  borrador: false,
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
