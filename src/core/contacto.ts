/** Normalización de datos de contacto, compartida por la API de titulares y por la importación (REQ-52, REQ-127). */

/** Celular de 10 dígitos; admite espacios, guiones, puntos y paréntesis. Devuelve los 10 dígitos o `null` si no cumple. */
export function normalizarCelular(x: string | null | undefined): string | null {
  const t = (x ?? '').replace(/[\s\-().]/g, '');
  return /^\d{10}$/.test(t) ? t : null;
}

const USUARIO = /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/;
const ETIQUETA = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/;

/**
 * Correo válido: un solo `@`, usuario y dominio no vacíos, dominio con punto y TLD de 2 o más letras, sin espacios ni
 * caracteres inválidos. Devuelve el correo recortado y en minúsculas, o `null` si no es válido (P-OPC-8).
 */
export function normalizarCorreo(x: string | null | undefined): string | null {
  const t = (x ?? '').trim().toLowerCase();
  const partes = t.split('@');
  if (partes.length !== 2) return null;
  const [usuario, dominio] = partes;
  if (usuario.length === 0 || usuario.length > 64 || !USUARIO.test(usuario)) return null;
  const etiquetas = dominio.split('.');
  if (dominio.length > 253 || etiquetas.length < 2) return null;
  if (!etiquetas.every((e) => e.length <= 63 && ETIQUETA.test(e))) return null;
  return /^[a-z]{2,}$/.test(etiquetas[etiquetas.length - 1]) ? t : null;
}
