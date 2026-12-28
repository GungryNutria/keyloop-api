/** El trazo de una firma en pantalla y los textos que se imprimen (spec 045). */

export type Punto = [number, number];
/** La firma dibujada: líneas de puntos en un recuadro de `ancho` × `alto`, desde arriba a la izquierda. Sin tiempos, velocidad ni presión. */
export interface Trazo {
  ancho: number;
  alto: number;
  lineas: Punto[][];
}

const MAX_LINEAS = 300;
const MAX_PUNTOS = 5_000;
const MAX_LADO = 10_000;

/** El trazo, solo con números; nulo si no es una firma: vacío, un punto, enorme o fuera del recuadro. */
export function revisarTrazo(x: unknown): Trazo | null {
  const { ancho, alto, lineas } = (typeof x === 'object' && x !== null ? x : {}) as Record<string, unknown>;
  const lado = (n: unknown): n is number => typeof n === 'number' && n > 0 && n <= MAX_LADO;
  if (!lado(ancho) || !lado(alto) || !Array.isArray(lineas) || lineas.length === 0 || lineas.length > MAX_LINEAS) return null;
  const limpias: Punto[][] = [];
  let puntos = 0;
  let largo = 0;
  for (const l of lineas as unknown[]) {
    if (!Array.isArray(l) || l.length === 0 || (puntos += l.length) > MAX_PUNTOS) return null;
    const linea: Punto[] = [];
    for (const p of l as unknown[]) {
      if (!Array.isArray(p) || p.length !== 2) return null;
      const [a, b] = p as unknown[];
      if (typeof a !== 'number' || typeof b !== 'number' || !(a >= 0 && a <= ancho && b >= 0 && b <= alto)) return null;
      const antes = linea.at(-1);
      if (antes) largo += Math.hypot(a - antes[0], b - antes[1]);
      linea.push([a, b]);
    }
    limpias.push(linea);
  }
  return largo < Math.min(ancho, alto) * 0.1 ? null : { ancho, alto, lineas: limpias };
}

/** Las líneas dentro de un recuadro de `ancho` × `alto`: solo la tinta, centrada y sin deformar, con el origen arriba a la izquierda. */
export function encajarTrazo(t: Trazo, ancho: number, alto: number): Punto[][] {
  const puntos = t.lineas.flat();
  const [xs, ys] = [puntos.map((p) => p[0]), puntos.map((p) => p[1])];
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const escala = Math.min(ancho / Math.max(x1 - x0, 1e-3), alto / Math.max(y1 - y0, 1e-3));
  const [dx, dy] = [(ancho - (x1 - x0) * escala) / 2, (alto - (y1 - y0) * escala) / 2];
  return t.lineas.map((l) => l.map(([x, y]): Punto => [dx + (x - x0) * escala, dy + (y - y0) * escala]));
}

/** Letras que no se separan en base y acento. */
const PARECIDAS: Record<string, string> = { ł: 'l', Ł: 'L', đ: 'd', Đ: 'D', ħ: 'h', Ħ: 'H', ı: 'i', ŧ: 't', Ŧ: 'T' };

/**
 * El texto con las letras que la fuente tiene (`juego`): lo que falta va sin acento y, si tampoco, como «?». La fuente del PDF no avisa: sin esto, una
 * «Ł» o una tilde suelta sale como otra letra. Un salto de línea o un tabulador queda como espacio.
 */
export function paraFuente(texto: string, juego: ReadonlySet<number>): string {
  const tiene = (c: string): boolean => juego.has(c.codePointAt(0) as number);
  return [...texto.normalize('NFC').replace(/\s+/g, ' ')]
    .map((c) => {
      if (tiene(c)) return c;
      const base = PARECIDAS[c] ?? [...c.normalize('NFD').replace(/\p{M}/gu, '')].map((x) => PARECIDAS[x] ?? x).join('');
      return base !== '' && [...base].every(tiene) ? base : '?';
    })
    .join('');
}

/** «María E.», o «J.» si es una sola palabra: para reconocerse sin decir quién es a quien vea la pantalla. */
export function nombreIncompleto(nombre: string): string {
  const inicial = (x: string) => `${[...x][0].toUpperCase()}.`;
  const [primero, segundo] = nombre.trim().split(/\s+/);
  if (!primero) return '';
  return segundo ? `${primero} ${inicial(segundo)}` : inicial(primero);
}
