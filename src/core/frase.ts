export const FRASE_MIN = 10;
export const FRASE_MAX = 120;

/** Lo único que puede traer. Sin comillas dobles ni sencillas, `<`, `>`, `/`, `@`, emojis, tabuladores ni saltos de línea. El CHECK `frases_dia_texto_ck` repite la lista. */
const PERMITIDOS = /^[A-Za-z0-9ÁÉÍÓÚÜÑáéíóúüñ .,;:¡!¿?()«»…%-]+$/;
const EMPIEZA = /^[A-Za-z0-9ÁÉÍÓÚÜÑáéíóúüñ¡¿(]/;
/** Un punto o dos puntos pegados a lo que sigue: `sitio.com`, `www.`, `1.2.3.4` o `javascript:`. Las horas (`8:30`) sí pasan. */
const PARECE_ENLACE = /\.[A-Za-z0-9ÁÉÍÓÚÜÑáéíóúüñ]|:[A-Za-zÁÉÍÓÚÜÑáéíóúüñ]/;

/**
 * Spec 056 (E5): ¿se puede enseñar tal cual como frase del día? Nadie la revisa antes de salir, así que solo pasa lo que está en la lista, y nunca se
 * corrige: tampoco se le quitan los espacios que sobran.
 */
export function fraseValida(texto: string): boolean {
  return (
    texto.length >= FRASE_MIN && texto.length <= FRASE_MAX && PERMITIDOS.test(texto) && EMPIEZA.test(texto) &&
    !texto.endsWith(' ') && !texto.includes('  ') && !PARECE_ENLACE.test(texto)
  );
}
