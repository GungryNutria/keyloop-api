import { createHash, timingSafeEqual } from 'node:crypto';

const digest = (x: string): Buffer => createHash('sha256').update(x, 'utf8').digest();

/**
 * Spec 020 F2 (T-3, S8): ¿`Authorization: Basic …` trae el usuario y una de las claves configuradas del webhook de Openpay? Openpay no
 * firma sus webhooks: el Basic es la defensa adicional (la verdad siempre sale del GET a Openpay). El usuario se compara por su SHA-256 y
 * la clave contra cada hash configurado (dos a la vez para rotar), todo en tiempo constante y sin salir antes: la respuesta tarda lo mismo
 * con un usuario o una clave equivocados.
 */
export function basicValido(cabecera: string | undefined, usuario: string, hashesClave: readonly string[]): boolean {
  const m = /^Basic ([A-Za-z0-9+/=]{1,400})$/.exec(cabecera?.trim() ?? '');
  const plano = m ? Buffer.from(m[1], 'base64').toString('utf8') : '';
  const i = plano.indexOf(':');
  const [u, clave] = i < 0 ? ['', ''] : [plano.slice(0, i), plano.slice(i + 1)];
  const usuarioOk = timingSafeEqual(digest(u), digest(usuario));
  const h = digest(clave);
  let claveOk = false;
  for (const x of hashesClave) {
    const esperado = Buffer.from(x, 'hex');
    if (esperado.length === h.length && timingSafeEqual(h, esperado)) claveOk = true;
  }
  return m !== null && i >= 0 && usuarioOk && claveOk;
}
