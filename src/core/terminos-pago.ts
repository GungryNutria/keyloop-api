/**
 * Términos y condiciones y política de reembolsos del pago en línea (spec 020 F2, T-2b; 023 Q7: casilla aparte en el Pagar). Mismo
 * patrón que `aviso-privacidad.ts`: el texto vive en keyloop-web (`src/residente/pagos/legal/terminos.md` y `reembolsos.md`) y aquí solo
 * va la versión vigente y el `sha256` de ese texto. El cliente manda solo la versión que mostró; la API la compara con esta (409
 * `TERMINOS_DESACTUALIZADOS`) y guarda como evidencia la versión y el hash de aquí (`pagos_terminos_aceptaciones`).
 *
 * `sha256`: de los bytes de `terminos.md` seguidos de los de `reembolsos.md` (LF, tal cual están en git, sin separador): una sola casilla
 * acepta los dos documentos. Una versión nueva es el texto nuevo en la web y este cambio, en el mismo release (la api primero).
 *
 * `borrador`: el texto es de ejemplo hasta que InnovAccess entregue el definitivo. En producción, con un borrador el Pagar no se ofrece
 * (`config.pagosEnLinea.pagar` falso: 422 `PAGO_EN_LINEA_NO_DISPONIBLE`); el arranque y las confirmaciones no cambian (`comun/config.ts`).
 */
export interface TerminosPago {
  /** `AAAA-MM-DD`, con sufijo `-n` si sale más de una el mismo día. */
  version: string;
  /** `sha256` en hexadecimal (minúsculas). */
  sha256: string;
  borrador: boolean;
}

/** Texto de ejemplo de keyloop-web (PR #80, `d961850`). */
export const TERMINOS_PAGO_VIGENTES: TerminosPago = {
  version: '2026-12-19',
  sha256: 'b7fe900990a8f35add9cf904f17dd710a06b31531fc9bc296c7e7dd3e93415d3',
  borrador: true,
};

/** ¿La versión que mostró el cliente es la vigente? */
export function sonTerminosVigentes(version: string, vigentes: TerminosPago = TERMINOS_PAGO_VIGENTES): boolean {
  return version === vigentes.version;
}
