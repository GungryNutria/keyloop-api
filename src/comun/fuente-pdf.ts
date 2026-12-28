/** Lo que Helvetica puede escribir en un PDF (WinAnsi); lo demás saldría como otra letra, sin error. Aparte de `pdf-firma.ts` para usarlo sin cargar pdfkit. */
export const JUEGO: ReadonlySet<number> = new Set([...new TextDecoder('windows-1252').decode(Uint8Array.from({ length: 224 }, (_, i) => i + 32))].map((c) => c.codePointAt(0) as number).filter((c) => c < 0x7f || c > 0x9f));

/** Las letras del texto que el PDF no puede escribir, sin repetir. */
export const letrasSinFuente = (texto: string): string[] => [...new Set(texto.normalize('NFC').replace(/\s+/g, ' '))].filter((c) => !JUEGO.has(c.codePointAt(0) as number));
