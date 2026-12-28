/**
 * Lector mínimo de Markdown de los textos que se firman (spec 045): encabezados, párrafos, citas, listas, negritas y ligas. Es el mismo de keyloop-web
 * (`residente/aviso-privacidad/markdown.ts`), que los pinta en pantalla: si uno cambia, cambian los dos, y ambos se prueban con el mismo ejemplo.
 */
export type EnLinea = { tipo: 'texto'; texto: string } | { tipo: 'negrita'; hijos: EnLinea[] } | { tipo: 'liga'; texto: string; href: string };

export type Bloque =
  | { tipo: 'titulo'; nivel: number; hijos: EnLinea[] }
  | { tipo: 'parrafo'; hijos: EnLinea[] }
  | { tipo: 'lista'; ordenada: false; elementos: EnLinea[][] }
  /** `numeros`: los escritos, uno por elemento; pueden saltarse y no siempre empiezan en 1. */
  | { tipo: 'lista'; ordenada: true; numeros: number[]; elementos: EnLinea[][] }
  | { tipo: 'cita'; bloques: Bloque[] };

const TITULO = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const CITA = /^>\s?(.*)$/;
const VINETA = /^\s*[-*+]\s+(.*)$/;
const NUMERO = /^\s*(\d{1,9})[.)]\s+(.*)$/;
const iniciaBloque = (l: string): boolean => [TITULO, CITA, VINETA, NUMERO].some((r) => r.test(l));

export function leerMarkdown(texto: string): Bloque[] {
  const lineas = texto.replace(/\r\n?/g, '\n').split('\n');
  const bloques: Bloque[] = [];
  let i = 0;
  while (i < lineas.length) {
    const l = lineas[i];
    if (!l.trim()) {
      i++;
      continue;
    }
    const titulo = TITULO.exec(l);
    if (titulo) {
      bloques.push({ tipo: 'titulo', nivel: titulo[1].length, hijos: leerEnLinea(titulo[2]) });
      i++;
      continue;
    }
    if (CITA.test(l)) {
      const cita: string[] = [];
      while (i < lineas.length && CITA.test(lineas[i])) cita.push((CITA.exec(lineas[i++]) as RegExpExecArray)[1]);
      bloques.push({ tipo: 'cita', bloques: leerMarkdown(cita.join('\n')) });
      continue;
    }
    if (VINETA.test(l)) {
      const elementos: EnLinea[][] = [];
      for (let m; i < lineas.length && (m = VINETA.exec(lineas[i])); i++) elementos.push(leerEnLinea(m[1]));
      bloques.push({ tipo: 'lista', ordenada: false, elementos });
      continue;
    }
    if (NUMERO.test(l)) {
      const [numeros, elementos]: [number[], EnLinea[][]] = [[], []];
      for (let m; i < lineas.length && (m = NUMERO.exec(lineas[i])); i++) {
        numeros.push(Number(m[1]));
        elementos.push(leerEnLinea(m[2]));
      }
      bloques.push({ tipo: 'lista', ordenada: true, numeros, elementos });
      continue;
    }
    const parrafo: string[] = [];
    while (i < lineas.length && lineas[i].trim() && !iniciaBloque(lineas[i])) parrafo.push(lineas[i++].trim());
    bloques.push({ tipo: 'parrafo', hijos: leerEnLinea(parrafo.join(' ')) });
  }
  return bloques;
}

const EN_LINEA = /\*\*(.+?)\*\*|\[([^\]]+)\]\(([^)\s]+)\)/g;
const HREF_PERMITIDO = /^(https?:\/\/|mailto:|\/(?![/\\]))/i;

export function leerEnLinea(texto: string): EnLinea[] {
  const salida: EnLinea[] = [];
  let desde = 0;
  for (const m of texto.matchAll(EN_LINEA)) {
    if (m.index > desde) salida.push({ tipo: 'texto', texto: texto.slice(desde, m.index) });
    if (m[1] !== undefined) salida.push({ tipo: 'negrita', hijos: leerEnLinea(m[1]) });
    else if (HREF_PERMITIDO.test(m[3])) salida.push({ tipo: 'liga', texto: m[2], href: m[3] });
    else salida.push({ tipo: 'texto', texto: m[2] });
    desde = m.index + m[0].length;
  }
  if (desde < texto.length) salida.push({ tipo: 'texto', texto: texto.slice(desde) });
  return salida;
}
