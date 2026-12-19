/**
 * Spec 022 (N1, poison message): solo un error transitorio de la base (serialización, deadlock o conexión) revierte el entrante para que n8n
 * y Meta lo reintenten. Cualquier otro se repetiría igual en cada reintento: el entrante se guarda marcado con error y se le contesta.
 */
const CODIGOS = new Set(['40001', '40P01', '57P01', '57P02', '57P03', '53300', 'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EPIPE']);
const MENSAJES = /connection terminated|connection timeout|terminating connection|cannot use a pool after calling end|client has encountered a connection error/i;

export function esTransitorio(e: unknown): boolean {
  const codigo = e !== null && typeof e === 'object' ? (e as { code?: unknown }).code : undefined;
  // SQLSTATE 08xxx: excepciones de conexión.
  if (typeof codigo === 'string' && (CODIGOS.has(codigo) || /^08[0-9A-Z]{3}$/.test(codigo))) return true;
  return e instanceof Error && MENSAJES.test(e.message);
}
