import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AVISO_PRIVACIDAD_VIGENTE, type AvisoPrivacidad } from '../core/aviso-privacidad';
import { TERMINOS_VIGENTES, type TerminosCondiciones } from '../core/terminos';
import { sha256 } from './sha256';

/** Los `.md` de `src/legal`; `nest build` los copia a `dist/legal` (`assets` de `nest-cli.json`). */
const CARPETA = join(__dirname, '..', 'legal');

export interface DocumentosLegales {
  avisoPrivacidad: AvisoPrivacidad & { texto: string };
  terminos: TerminosCondiciones & { texto: string };
}

/**
 * Los textos vigentes que acepta el residente (spec 055, R-2), copia byte por byte de los de keyloop-web. Lanza si falta el archivo o si su
 * huella no es la de la constante vigente: es mejor no arrancar que mostrar un texto y guardar la aceptación de otro.
 */
export function cargarDocumentosLegales(aviso: AvisoPrivacidad = AVISO_PRIVACIDAD_VIGENTE, terminos: TerminosCondiciones = TERMINOS_VIGENTES, carpeta = CARPETA): DocumentosLegales {
  const leer = (documento: string, { version, sha256: huella, borrador }: AvisoPrivacidad | TerminosCondiciones) => {
    const archivo = `${documento}/${version}.md`;
    let texto: string;
    try {
      texto = readFileSync(join(carpeta, documento, `${version}.md`), 'utf8');
    } catch {
      throw new Error(`Texto legal inválido: ${archivo}: no está`);
    }
    if (sha256(texto) !== huella) throw new Error(`Texto legal inválido: ${archivo}: no tiene la huella vigente`);
    return { version, sha256: huella, borrador, texto };
  };
  return { avisoPrivacidad: leer('aviso_privacidad', aviso), terminos: leer('terminos', terminos) };
}
