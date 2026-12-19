import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Spec 022 (AC-1): `X-Hub-Signature-256: sha256=<hex>` es el HMAC-SHA256 del cuerpo CRUDO con el App Secret de Meta. Se compara en tiempo
 * constante. Sin secreto, sin cabecera o con un formato raro: inválida.
 */
export function firmaValida(cuerpo: Buffer, cabecera: string | undefined, secreto: string | null): boolean {
  if (!secreto || !cabecera) return false;
  const m = /^sha256=([0-9a-f]{64})$/i.exec(cabecera.trim());
  if (!m) return false;
  const esperada = createHmac('sha256', secreto).update(cuerpo).digest();
  return timingSafeEqual(esperada, Buffer.from(m[1], 'hex'));
}

/** La firma de un cuerpo (para las pruebas y para documentar a n8n). */
export function firmar(cuerpo: Buffer | string, secreto: string): string {
  return `sha256=${createHmac('sha256', secreto).update(cuerpo).digest('hex')}`;
}

/**
 * ¿El Bearer es uno de los tokens configurados? Compara el SHA-256 contra todos (sin salir antes) y en tiempo constante. Devuelve el
 * índice del token o -1.
 */
export function tokenDeBot(token: string, hashes: readonly string[]): number {
  const h = createHash('sha256').update(token).digest();
  let encontrado = -1;
  hashes.forEach((x, i) => {
    if (timingSafeEqual(h, Buffer.from(x, 'hex')) && encontrado < 0) encontrado = i;
  });
  return encontrado;
}
