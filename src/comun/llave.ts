import { createHash, timingSafeEqual } from 'node:crypto';

const digest = (x: string): Buffer => createHash('sha256').update(x, 'utf8').digest();

/** ¿La clave es la de alguno de esos SHA-256 (hex)? Los compara todos, en tiempo constante y sin salir antes. */
export function claveCoincide(clave: string, hashes: readonly string[]): boolean {
  const h = digest(clave);
  let ok = false;
  for (const x of hashes) {
    const esperado = Buffer.from(x, 'hex');
    if (esperado.length === h.length && timingSafeEqual(h, esperado)) ok = true;
  }
  return ok;
}

/** Spec 056 (E5): ¿`Authorization: Bearer …` trae una de las llaves configuradas? Son 32 bytes al azar: 43 caracteres en base64url o 64 en hex. */
export function bearerValido(cabecera: string | undefined, hashes: readonly string[]): boolean {
  const m = /^Bearer ([A-Za-z0-9_-]{43,128})$/.exec(cabecera ?? '');
  return claveCoincide(m?.[1] ?? '', hashes) && m !== null;
}
