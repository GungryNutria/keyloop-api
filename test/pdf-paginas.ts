/**
 * Texto por página de un PDF de PDFKit sin compresión (`compress: false`), para las invariantes de paginación del reporte de cierre
 * (spec 012, AC-7, D-7). Sigue el orden de `/Kids` y lee cada `BT … ET` con su `Tm` y sus cadenas hexadecimales (WinAnsi).
 */

export interface LineaPdf {
  x: number;
  /** Desde el borde superior de la página (pt), a la línea base. */
  y: number;
  texto: string;
}

export interface PaginaPdf {
  lineas: LineaPdf[];
  /** Todo el texto de la página, línea por línea (en orden de dibujo). */
  texto: string;
}

// WinAnsi 0x80..0x9F → Unicode (lo demás coincide con latin1).
const WIN_ANSI: Record<number, string> = {
  0x80: '€', 0x82: '‚', 0x83: 'ƒ', 0x84: '„', 0x85: '…', 0x86: '†', 0x87: '‡', 0x88: 'ˆ', 0x89: '‰', 0x8a: 'Š', 0x8b: '‹', 0x8c: 'Œ', 0x8e: 'Ž',
  0x91: '‘', 0x92: '’', 0x93: '“', 0x94: '”', 0x95: '•', 0x96: '–', 0x97: '—', 0x98: '˜', 0x99: '™', 0x9a: 'š', 0x9b: '›', 0x9c: 'œ', 0x9e: 'ž', 0x9f: 'Ÿ',
};

const decodificar = (hex: string): string =>
  [...Buffer.from(hex, 'hex')].map((b) => WIN_ANSI[b] ?? String.fromCharCode(b)).join('');

export function paginasPdf(pdf: Buffer): PaginaPdf[] {
  const fuente = pdf.toString('latin1');
  const objetos = new Map<number, string>();
  for (const m of fuente.matchAll(/(\d+) 0 obj\s*([\s\S]*?)endobj/g)) objetos.set(Number(m[1]), m[2]);
  const raiz = [...objetos.values()].find((o) => /\/Type \/Pages\b/.test(o));
  if (!raiz) throw new Error('PDF sin /Pages');
  const kids = [...(raiz.match(/\/Kids \[([^\]]*)\]/)?.[1] ?? '').matchAll(/(\d+) 0 R/g)].map((m) => Number(m[1]));
  // La altura de la página para pasar la `y` de PDF (desde abajo) a la de pdfkit (desde arriba).
  return kids.map((id) => {
    const pagina = objetos.get(id) ?? '';
    const alto = Number(pagina.match(/\/MediaBox \[\S+ \S+ \S+ (\S+)\]/)?.[1] ?? 0);
    const contenido = Number(pagina.match(/\/Contents (\d+) 0 R/)?.[1]);
    const stream = objetos.get(contenido)?.match(/stream\r?\n([\s\S]*?)endstream/)?.[1] ?? '';
    const lineas: LineaPdf[] = [];
    for (const bt of stream.matchAll(/BT\s([\s\S]*?)\sET/g)) {
      const tm = bt[1].match(/1 0 0 1 (\S+) (\S+) Tm/);
      const texto = [...bt[1].matchAll(/<([0-9a-f]*)>/g)].map((h) => decodificar(h[1])).join('');
      if (texto !== '') lineas.push({ x: Number(tm?.[1] ?? 0), y: alto - Number(tm?.[2] ?? 0), texto });
    }
    return { lineas, texto: lineas.map((l) => l.texto).join('\n') };
  });
}
