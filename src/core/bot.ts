/**
 * Spec 022 (T-1): reglas puras del acceso del bot de WhatsApp (n8n) a la API.
 * El bot no es un rol de la matriz (H7): entra con un Bearer propio (`BotGuard`) y cada ruta `@Bot()` pide un alcance.
 */

/** Lo que puede hacer el token de n8n: recibir entrantes (T-1), avisos (T-2), notificaciones (T-3b) y medios (T-3a). */
export const ALCANCES_BOT = ['entrantes', 'avisos', 'notificaciones', 'medios'] as const;
export type AlcanceBot = (typeof ALCANCES_BOT)[number];

export interface TokenBot {
  /** SHA-256 en hex (minúsculas) del token en claro. */
  sha256: string;
  alcances: AlcanceBot[];
}

/** `hash` o `hash@alcance+alcance`, separados por coma (dos a la vez para rotar). Sin `@`, todos los alcances. */
export function tokensDeBot(valor: string): TokenBot[] {
  const tokens = valor.split(',').map((x) => {
    const [sha256, alcances] = x.split('@');
    const lista = alcances ? alcances.split('+') : [...ALCANCES_BOT];
    const desconocidos = lista.filter((a) => !(ALCANCES_BOT as readonly string[]).includes(a));
    if (desconocidos.length > 0) throw new Error(`alcance desconocido: ${desconocidos.join(', ')} (válidos: ${ALCANCES_BOT.join(', ')})`);
    return { sha256, alcances: [...new Set(lista)] as AlcanceBot[] };
  });
  if (tokens.length > 2) throw new Error('a lo más dos tokens (el vigente y el que se está rotando)');
  if (new Set(tokens.map((t) => t.sha256)).size !== tokens.length) throw new Error('los dos tokens son el mismo');
  return tokens;
}

/**
 * Límite de entrantes por celular (spec 022, P-6): 20 en una ventana de 10 min. El 21 deja al celular en pausa 10 min: se le contesta UNA
 * vez ("Recibí muchos mensajes seguidos…") y lo demás se guarda sin contestar. Al terminar la pausa vuelve a contar desde cero.
 */
export const LIMITE_ENTRANTES = { max: 20, ventanaMs: 10 * 60_000, pausaMs: 10 * 60_000 };

export interface ContadorEntrantes {
  ventanaInicio: Date | null;
  entrantesVentana: number;
  silenciadoHasta: Date | null;
}

/**
 * Cuenta un entrante nuevo. `permitido` falso: no se procesa (en pausa de antes o recién pausado por pasarse). `avisar`: es el que acaba de
 * pasarse del límite; se le contesta el único mensaje de la pausa.
 */
export function contarEntrante(c: ContadorEntrantes, ahora: Date): { permitido: boolean; avisar: boolean; contador: ContadorEntrantes } {
  if (c.silenciadoHasta && c.silenciadoHasta > ahora) return { permitido: false, avisar: false, contador: c };
  const vigente = c.ventanaInicio !== null && ahora.getTime() - c.ventanaInicio.getTime() < LIMITE_ENTRANTES.ventanaMs;
  const contador = { ventanaInicio: vigente ? c.ventanaInicio : ahora, entrantesVentana: (vigente ? c.entrantesVentana : 0) + 1, silenciadoHasta: null };
  if (contador.entrantesVentana > LIMITE_ENTRANTES.max) {
    // La pausa reinicia la ventana: al terminar, el siguiente entrante cuenta como el primero.
    return { permitido: false, avisar: true, contador: { ventanaInicio: null, entrantesVentana: 0, silenciadoHasta: new Date(ahora.getTime() + LIMITE_ENTRANTES.pausaMs) } };
  }
  return { permitido: true, avisar: false, contador };
}
