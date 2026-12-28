/** Documentos que el cliente firma sobre el PDF que sube el administrador (spec 045): quién firma qué, los recuadros y el trazo. Sin PDF ni base. */

export const CLASES_FIRMA = ['aviso_privacidad', 'reglamento'] as const;
export type ClaseFirma = (typeof CLASES_FIRMA)[number];
/** Cada tipo tiene su reglamento; el aviso de privacidad es el mismo para los tres. */
export const TIPOS_QUE_FIRMAN = ['residente', 'proveedor', 'escolar'] as const;
export const firmaDocumentos = (tipo: string): boolean => (TIPOS_QUE_FIRMAN as readonly string[]).includes(tipo);

export interface VersionPublicada {
  version: number;
  exigeFirmarOtraVez: boolean;
}

/** La versión más baja que todavía vale, de todas las publicadas: la última que exigió firmar otra vez o, si ninguna, la primera. */
export const minimaExigida = (publicadas: readonly VersionPublicada[]): number => Math.max(1, ...publicadas.filter((v) => v.exigeFirmarOtraVez).map((v) => v.version));
export const estaFirmado = (firmadas: readonly number[], publicadas: readonly VersionPublicada[]): boolean => firmadas.some((v) => v >= minimaExigida(publicadas));

// --- recuadros ---

export const TIPOS_CAMPO = ['firma', 'nombre', 'fecha', 'domicilio', 'atendio'] as const;
export type TipoCampo = (typeof TIPOS_CAMPO)[number];
export type CampoTexto = Exclude<TipoCampo, 'firma'>;

/** Un recuadro, en fracciones (0 a 1) de la hoja como se ve: con su giro y su recorte, desde arriba a la izquierda. */
export interface CampoFirma {
  tipo: TipoCampo;
  /** Desde 1. */
  pagina: number;
  x: number;
  y: number;
  ancho: number;
  alto: number;
}

export const MAX_CAMPOS = 20;
export const MAX_PAGINAS = 30;
const [MIN_ANCHO, MIN_ALTO] = [0.03, 0.01];
/** Lo que se pierde al redondear en el navegador. */
const HOLGURA = 1e-6;

export interface ErrorCampo {
  campo: string;
  codigo: 'demasiados' | 'pagina' | 'fuera_de_la_hoja' | 'muy_chico';
  mensaje: string;
}

export function revisarCampos(campos: readonly CampoFirma[], paginas: number): ErrorCampo[] {
  if (campos.length > MAX_CAMPOS) return [{ campo: 'campos', codigo: 'demasiados', mensaje: `Son más de ${MAX_CAMPOS} recuadros.` }];
  return campos.flatMap((c, i): ErrorCampo[] => {
    const campo = `campos.${i}`;
    if (!Number.isInteger(c.pagina) || c.pagina < 1 || c.pagina > paginas) return [{ campo, codigo: 'pagina', mensaje: 'Esa hoja no existe.' }];
    const dentro = [c.x, c.y, c.ancho, c.alto].every((n) => Number.isFinite(n) && n >= 0) && c.x + c.ancho <= 1 + HOLGURA && c.y + c.alto <= 1 + HOLGURA;
    if (!dentro) return [{ campo, codigo: 'fuera_de_la_hoja', mensaje: 'El recuadro se sale de la hoja.' }];
    return c.ancho < MIN_ANCHO || c.alto < MIN_ALTO ? [{ campo, codigo: 'muy_chico', mensaje: 'El recuadro es muy chico.' }] : [];
  });
}

/** Los que faltan de los cinco, todos obligatorios para publicar. */
export const sinMarcar = (campos: readonly Pick<CampoFirma, 'tipo'>[]): TipoCampo[] => TIPOS_CAMPO.filter((t) => !campos.some((c) => c.tipo === t));

export interface Caja {
  x: number;
  y: number;
  ancho: number;
  alto: number;
}
export type Matriz = [number, number, number, number, number, number];

const giroNormal = (giro: number): number => ((giro % 360) + 360) % 360;

/** Lo que mide la hoja como se ve. */
export const hojaVisible = (caja: Caja, giro: number): { ancho: number; alto: number } => (giroNormal(giro) % 180 === 0 ? { ancho: caja.ancho, alto: caja.alto } : { ancho: caja.alto, alto: caja.ancho });

/**
 * La matriz `cm` que lleva de la hoja como se ve (origen abajo a la izquierda, hacia arriba) a la hoja del PDF, sin girar. Con ella se dibuja siempre
 * derecho y el visor, al girar la hoja, lo deja donde se marcó.
 */
export function matrizVisible({ x, y, ancho, alto }: Caja, giro: number): Matriz {
  switch (giroNormal(giro)) {
    case 90: return [0, 1, -1, 0, x + ancho, y];
    case 180: return [-1, 0, 0, -1, x + ancho, y + alto];
    case 270: return [0, -1, 1, 0, x, y + alto];
    default: return [1, 0, 0, 1, x, y];
  }
}

// --- trazo ---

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

/** Las líneas dentro de un recuadro de `ancho` × `alto` puntos: solo la tinta, centrada y sin deformar, con el origen abajo a la izquierda. */
export function encajarTrazo(t: Trazo, ancho: number, alto: number): Punto[][] {
  const puntos = t.lineas.flat();
  const [xs, ys] = [puntos.map((p) => p[0]), puntos.map((p) => p[1])];
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const escala = Math.min(ancho / Math.max(x1 - x0, 1e-3), alto / Math.max(y1 - y0, 1e-3));
  const [dx, dy] = [(ancho - (x1 - x0) * escala) / 2, (alto - (y1 - y0) * escala) / 2];
  return t.lineas.map((l) => l.map(([x, y]): Punto => [dx + (x - x0) * escala, alto - dy - (y - y0) * escala]));
}

// --- texto ---

const TAMANO_MAXIMO = 12;
export const INTERLINEA = 1.15;

/** El texto completo en el recuadro: a 12 puntos si cabe; si no, en más renglones y más chico. Nunca se corta: la evidencia dice lo mismo que la hoja. */
export function ajustarTexto(texto: string, ancho: number, alto: number, medir: (texto: string, tamano: number) => number): { tamano: number; lineas: string[] } {
  for (let tamano = Math.min(TAMANO_MAXIMO, alto / INTERLINEA); ; tamano *= 0.93) {
    const lineas = renglones(texto, ancho, (t) => medir(t, tamano));
    if (lineas && lineas.length * tamano * INTERLINEA <= alto + 1e-6) return { tamano, lineas };
  }
}

/** Parte por palabras y, si una sola no cabe, por letras; nulo si ni una letra cabe. */
function renglones(texto: string, ancho: number, medir: (t: string) => number): string[] | null {
  const lineas: string[] = [];
  let actual = '';
  for (const palabra of texto.split(' ')) {
    if (medir(actual ? `${actual} ${palabra}` : palabra) <= ancho) {
      actual = actual ? `${actual} ${palabra}` : palabra;
      continue;
    }
    if (actual) lineas.push(actual);
    actual = '';
    for (const letra of palabra) {
      if (medir(actual + letra) <= ancho) actual += letra;
      else {
        if (!actual) return null;
        lineas.push(actual);
        actual = letra;
      }
    }
  }
  return [...lineas, actual];
}

/** Letras que no se separan en base y acento. */
const PARECIDAS: Record<string, string> = { ł: 'l', Ł: 'L', đ: 'd', Đ: 'D', ħ: 'h', Ħ: 'H', ı: 'i', ŧ: 't', Ŧ: 'T' };

/** El texto con las letras que la fuente tiene (`juego`): lo que falta va sin acento y, si tampoco, como «?». */
export function paraFuente(texto: string, juego: ReadonlySet<number>): string {
  const tiene = (c: string): boolean => juego.has(c.codePointAt(0) as number);
  return [...texto.normalize('NFC').replace(/\s+/g, ' ').trim()]
    .map((c) => {
      if (tiene(c)) return c;
      const base = PARECIDAS[c] ?? [...c.normalize('NFD').replace(/\p{M}/gu, '')].map((x) => PARECIDAS[x] ?? x).join('');
      return base !== '' && [...base].every(tiene) ? base : '?';
    })
    .join('');
}
