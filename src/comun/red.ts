import { isIPv6 } from 'node:net';

/**
 * La red de una dirección, para contar intentos: la IPv4 completa o los primeros 64 bits de una IPv6, que es lo que se le da a un solo cliente (cambiar
 * de dirección dentro de ellos no cuesta nada).
 */
export function redDe(ip: string): string {
  const v4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (v4) return v4[1];
  if (!isIPv6(ip)) return ip;
  const [antes, despues] = ip.split('%')[0].split('::').map((x) => (x ? x.split(':') : []));
  const grupos = despues ? [...antes, ...Array<string>(Math.max(0, 8 - antes.length - despues.length)).fill('0'), ...despues] : antes;
  return `${grupos.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(':')}::/64`;
}
