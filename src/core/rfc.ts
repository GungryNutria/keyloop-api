const RFC_MORAL = /^[A-ZÑ&]{3}\d{2}(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])[A-Z0-9]{3}$/;
const RFC_FISICA = /^[A-ZÑ&]{4}\d{2}(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])[A-Z0-9]{3}$/;

export type ResultadoRfc = { valido: true; rfc: string; tipo: 'moral' | 'fisica' } | { valido: false };

/** REQ-103: solo el formato (12 caracteres persona moral, 13 persona física, con fecha válida). */
export function validarRfc(entrada: string): ResultadoRfc {
  const rfc = entrada.trim().toUpperCase();
  if (RFC_MORAL.test(rfc)) return { valido: true, rfc, tipo: 'moral' };
  if (RFC_FISICA.test(rfc)) return { valido: true, rfc, tipo: 'fisica' };
  return { valido: false };
}
