import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { letrasSinFuente } from './fuente-pdf';
import { DOCUMENTOS_FIRMA, type DocumentoFirma, MANIFIESTO, revisarVariables, type VersionTexto } from '../core/textos-firma';

/** Los `.md` de `src/legal`; `nest build` los copia a `dist/legal` (`assets` de `nest-cli.json`). */
const CARPETA = join(__dirname, '..', 'legal');

export const sha256 = (x: string | Buffer): string => createHash('sha256').update(x).digest('hex');

export interface TextoCargado extends VersionTexto {
  texto: string;
}

/** Las versiones que se usan en este ambiente, con su texto, de la más vieja a la más nueva. */
export class CatalogoTextos {
  constructor(private readonly documentos: Record<DocumentoFirma, TextoCargado[]>) {}

  versiones(d: DocumentoFirma): TextoCargado[] {
    return this.documentos[d];
  }

  /** La que se lee y se firma hoy, o nada si todavía no hay ninguna. */
  vigente(d: DocumentoFirma): TextoCargado | undefined {
    return this.documentos[d].at(-1);
  }
}

/**
 * Lee y comprueba todos los textos al arrancar. Lanza, con todos los problemas juntos, si falta un archivo, si cambió sin cambiar de versión, si sus
 * variables no son las declaradas o si trae letras que el PDF no puede escribir: es mejor no arrancar que dar a firmar otro texto. En producción los borradores se comprueban pero no se usan.
 */
export function cargarTextos(produccion: boolean, manifiesto: Record<DocumentoFirma, readonly VersionTexto[]> = MANIFIESTO, carpeta = CARPETA): CatalogoTextos {
  const problemas: string[] = [];
  const cargar = (d: DocumentoFirma) =>
    manifiesto[d].flatMap((v, i, todas): TextoCargado[] => {
      const archivo = `${d}/${v.version}.md`;
      let datos: Buffer;
      try {
        datos = readFileSync(join(carpeta, d, `${v.version}.md`));
      } catch {
        problemas.push(`${archivo}: no está`);
        return [];
      }
      if (sha256(datos) !== v.sha256) problemas.push(`${archivo}: cambió sin cambiar de versión`);
      const texto = datos.toString('utf8');
      problemas.push(...revisarVariables(texto, v.variables, i < todas.length - 1).map((p) => `${archivo}: ${p}`));
      const letras = letrasSinFuente(texto);
      if (letras.length > 0) problemas.push(`${archivo}: el PDF no puede escribir ${letras.join(' ')}`);
      return v.borrador && produccion ? [] : [{ ...v, texto }];
    });
  const documentos = Object.fromEntries(DOCUMENTOS_FIRMA.map((d) => [d, cargar(d)])) as Record<DocumentoFirma, TextoCargado[]>;
  if (problemas.length > 0) throw new Error(`Textos para firmar inválidos: ${problemas.join('; ')}`);
  return new CatalogoTextos(documentos);
}
