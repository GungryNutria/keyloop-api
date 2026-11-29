import { Logger } from '@nestjs/common';
import type { Proposito } from '../../db/acceso-residente';

/** Manda el código de 6 dígitos al correo. Es una función, no una jerarquía: en el PoC solo existe `registro`. */
export type EnviadorCodigo = (correo: string, proposito: Proposito, codigo: string) => Promise<void>;
export const ENVIADOR_CODIGO = 'ENVIADOR_CODIGO';

/** `a•••@example.com`: primer carácter del usuario, tres puntos siempre (no revelan la longitud) y el dominio; un solo carácter: `•••@example.com`. */
export function enmascarar(correo: string): string {
  const [usuario, dominio] = correo.split('@');
  return `${usuario.length > 1 ? usuario[0] : ''}•••@${dominio}`;
}

const log = new Logger('CodigoResidente');

/** CODIGO_MODO=registro (PoC): el código va al log de la API de dev, con el correo enmascarado. Producción no arranca con este modo. */
export const enviadorRegistro: EnviadorCodigo = async (correo, proposito, codigo) => {
  log.log(`codigo-residente ${enmascarar(correo)} ${proposito} ${codigo}`);
};
