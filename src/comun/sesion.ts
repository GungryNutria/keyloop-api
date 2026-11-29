import type { Rol } from '../core/matriz';
import type { TitularResidente } from '../db/acceso-residente';

/** Sesión ya resuelta de la petición (la pone SesionGuard). */
export interface SesionActual {
  sesionId: string;
  tokenSha256: string;
  usuarioId: string;
  nombre: string;
  rol: Rol;
  /** Nulo para el operador. */
  empresaId: string | null;
  /** Privadas permitidas: todas las de la empresa para el administrador, las asignadas para los demás. */
  privadas: string[];
  privadaActivaId: string | null;
}

export const NOMBRE_COOKIE = '__Host-keyloop';

export function leerCookie(cabecera: string | undefined, nombre: string): string | undefined {
  for (const par of (cabecera ?? '').split(';')) {
    const i = par.indexOf('=');
    if (i > 0 && par.slice(0, i).trim() === nombre) return decodeURIComponent(par.slice(i + 1).trim());
  }
  return undefined;
}

/** Sesión de residente ya resuelta de la petición (la pone ResidenteGuard). */
export interface SesionResidente {
  sesionId: string;
  tokenSha256: string;
  cuentaId: string;
  correo: string;
  /** Todos los titulares que ve la cuenta (REQ-R15). */
  titulares: TitularResidente[];
  /** El titular elegido; nulo mientras no elija (solo en las rutas `@SinTitular()`). */
  titular: TitularResidente | null;
}

/** El token de `Authorization: Bearer <token>`; las rutas de residente nunca leen la cookie. */
export function leerBearer(cabecera: string | undefined): string | undefined {
  return /^Bearer\s+(\S+)$/i.exec(cabecera ?? '')?.[1];
}
