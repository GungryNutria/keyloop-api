import type { Rol } from '../core/matriz';
import type { Canal, TitularResidente } from '../db/acceso-residente';

/** Sesión ya resuelta de la petición (la pone SesionGuard). */
export interface SesionActual {
  sesionId: string;
  tokenSha256: string;
  usuarioId: string;
  nombre: string;
  rol: Rol;
  empresaId: string;
  /** Privadas permitidas: todas las de la empresa para el administrador, las asignadas para los demás. */
  privadas: string[];
  privadaActivaId: string | null;
}

export const NOMBRE_COOKIE = '__Host-keyloop';
/** Cookie de la sesión web del residente (spec 020, T-4). Nunca sirve en el panel, ni la del panel aquí. */
export const NOMBRE_COOKIE_RESIDENTE = '__Host-keyloop-residente';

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
  celular: string;
  /** Por dónde llegó el token: `app` (Bearer) o `web` (cookie). */
  canal: Canal;
  /** Todos los titulares que ve la cuenta (REQ-R15). */
  titulares: TitularResidente[];
  /** El titular elegido; nulo mientras no elija (solo en las rutas `@SinTitular()`). */
  titular: TitularResidente | null;
  /** ¿La cuenta aceptó la versión vigente del aviso de privacidad? Falso solo en las rutas `@SinAviso()` (spec 023). */
  avisoAceptado: boolean;
  /** ¿La cuenta aceptó la versión vigente de los términos y condiciones? Falso solo en las rutas `@SinAviso()` (spec 025, T-5). */
  terminosAceptados: boolean;
}

/** El token de `Authorization: Bearer <token>`. */
export function leerBearer(cabecera: string | undefined): string | undefined {
  return /^Bearer\s+(\S+)$/i.exec(cabecera ?? '')?.[1];
}

/**
 * El token de residente de la petición y su canal: el Bearer (app) o, si no hay, la cookie `__Host-keyloop-residente` (web).
 * La cookie del panel nunca se lee aquí.
 */
export function tokenResidente(cabeceras: { authorization?: string; cookie?: string }): { token: string; canal: Canal } | null {
  const bearer = leerBearer(cabeceras.authorization);
  if (bearer) return { token: bearer, canal: 'app' };
  const cookie = leerCookie(cabeceras.cookie, NOMBRE_COOKIE_RESIDENTE);
  return cookie ? { token: cookie, canal: 'web' } : null;
}
