import { createHmac } from 'node:crypto';
import type { EntityManager } from 'typeorm';
import { sha256 } from '../../comun/sha256';

/**
 * El código de 6 dígitos de un pre-registro (spec 051): sale del token de su enlace, así que al abrirlo otra vez se ve el mismo sin guardarlo. `n` cambia
 * solo si ese código ya lo tiene otro pre-registro vivo de la privada.
 */
export const codigoDe = (token: string, n: number): string => (BigInt(`0x${createHmac('sha256', token).update(`codigo:${n}`).digest('hex')}`) % 1_000_000n).toString().padStart(6, '0');

/** Lo único que se guarda del código. */
export const huellaDelCodigo = (privadaId: string, codigo: string): string => sha256(`${privadaId}:${codigo}`);

/** Cancela el enlace vivo de un pre-registro, con la ancla ya bloqueada: ni el enlace ni su código vuelven a servir. */
export const cancelarEnlaceRegistro = (m: EntityManager, privadaId: string, altaId: string, por: string): Promise<unknown> =>
  m.query('UPDATE enlaces_pre_registro SET cancelado_en = now(), actualizado_en = now(), actualizado_por = $3 WHERE privada_id = $1 AND alta_id = $2 AND cancelado_en IS NULL', [privadaId, altaId, por]);
