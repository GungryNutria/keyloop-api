import { StreamableFile } from '@nestjs/common';
import type { Response } from 'express';
import type { Readable } from 'node:stream';

/** Entrega un archivo del almacén: en línea, sin caché y sin decir de quién es. */
export function entregarArchivo(res: Response, { flujo, bytes }: { flujo: Readable; bytes: number }): StreamableFile {
  // Si quien lo pidió se va, se deja de leer del almacén.
  res.on('close', () => flujo.destroy());
  res.set({ 'Content-Type': 'application/pdf', 'Content-Length': String(bytes), 'Content-Disposition': 'inline; filename="documento.pdf"', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store' });
  return new StreamableFile(flujo);
}
