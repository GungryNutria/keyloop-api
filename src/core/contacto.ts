/** Normalización de datos de contacto, compartida por la API de titulares y por la importación (REQ-52, REQ-127). */

/** Celular de 10 dígitos; admite espacios, guiones, puntos y paréntesis. Devuelve los 10 dígitos o `null` si no cumple. */
export function normalizarCelular(x: string | null | undefined): string | null {
  const t = (x ?? '').replace(/[\s\-().]/g, '');
  return /^\d{10}$/.test(t) ? t : null;
}

/**
 * Teléfono provisional (003/REQ-12): lo pone el sistema a quien no tiene teléfono y nadie lo puede capturar (REQ-11).
 * Se guarda así en la base, pero la API nunca lo devuelve: lo trata como dato faltante (REQ-13).
 */
export const TELEFONO_PROVISIONAL = '0000000000';

export function esTelefonoProvisional(x: string | null | undefined): boolean {
  return x === TELEFONO_PROVISIONAL;
}

/** Residente, proveedor y escolar exigen teléfono; en visita programada y personal especial es opcional (REQ-10). */
export function exigeTelefono(tipo: string): boolean {
  return tipo === 'residente' || tipo === 'proveedor' || tipo === 'escolar';
}

/** Lo que la API muestra del celular guardado: el provisional se oculta como `null`. */
export function celularVisible(x: string | null | undefined): string | null {
  return x == null || esTelefonoProvisional(x) ? null : x;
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

/**
 * Celular de México como identidad del residente (spec 020): los 10 dígitos de `titulares.celular`. Además de lo que
 * acepta `normalizarCelular`, admite la lada de país (`52`, `+52`) y el `1` de móvil anterior a 2019 (`521`, `+521`),
 * porque el residente lo copia de WhatsApp. Devuelve los 10 dígitos o `null`.
 */
export function normalizarCelularMx(x: string | null | undefined): string | null {
  const t = (x ?? '').trim().replace(/[\s\-().]/g, '').replace(/^\+/, '');
  if (/^\d{10}$/.test(t)) return t;
  const conLada = /^521?(\d{10})$/.exec(t);
  return conLada ? conLada[1] : null;
}

/** El celular de 10 dígitos en formato E.164 (`+52` + 10 dígitos), como lo pide WhatsApp; `null` si no son 10 dígitos. */
export function aE164(celular: string): string | null {
  return /^\d{10}$/.test(celular) ? `+52${celular}` : null;
}

/**
 * Spec 021 (AC-14): el consentimiento de avisos por WhatsApp solo vale para el celular con el que se dio. Si el titular cambia de
 * celular (o vuelve al provisional), el consentimiento queda sin efecto hasta que se vuelva a dar.
 */
export function consentimientoVigente(aviso: { acepta: boolean; celular: string } | null | undefined, celularTitular: string | null): boolean {
  return !!aviso && aviso.acepta && celularVisible(celularTitular) !== null && aviso.celular === celularTitular;
}
