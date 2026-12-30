import { applyDecorators, createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import type { Accion } from '../core/matriz';
import type { SesionActual, SesionResidente } from './sesion';

/** Ruta sin sesión (entrar, salir, health). */
export const Publico = () => SetMetadata('publico', true);
/** Ruta que se puede usar sin haber elegido privada activa (si no, responde 409 ELEGIR_PRIVADA). */
export const SinPrivada = () => SetMetadata('sinPrivada', true);
/** Acción de la matriz (`core/matriz.ts`) que exige la ruta. */
export const Permiso = (accion: Accion) => SetMetadata('permiso', accion);

export const Sesion = createParamDecorator((_: unknown, ctx: ExecutionContext): SesionActual => ctx.switchToHttp().getRequest().sesion);

/** Ruta (o controlador) de residentes: Bearer (app) o cookie `__Host-keyloop-residente` (web), nunca la del panel; apagada si RESIDENTES_HABILITADO es falso. */
export const Residente = () => SetMetadata('residente', true);
/** Ruta de residente que se puede usar sin haber elegido titular (si no, responde 409 ELEGIR_TITULAR). */
export const SinTitular = () => SetMetadata('sinTitular', true);
/**
 * Ruta de residente que se puede usar sin haber aceptado el aviso de privacidad vigente (si no, responde 409 ACEPTAR_AVISO; spec 023) ni los
 * términos y condiciones vigentes (si no, 409 ACEPTAR_TERMINOS; spec 025, T-5).
 */
export const SinAviso = () => SetMetadata('sinAviso', true);

export const SesionDeResidente = createParamDecorator((_: unknown, ctx: ExecutionContext): SesionResidente => ctx.switchToHttp().getRequest().residente);

/**
 * Ruta sin la transacción de la petición (spec 020 F2): `TransaccionInterceptor` no abre `conContexto` y el servicio corre tramos cortos y
 * secuenciales, cada uno con su propia transacción (`PagosDb`). Para las rutas que llaman a un tercero por HTTP: nunca queda una
 * transacción (ni su conexión del pool) abierta durante la llamada. Los guards ya corrieron (sesión, titular, aviso).
 */
export const SinTransaccion = () => SetMetadata('sinTransaccion', true);

/**
 * Ruta de la pasarela de pagos (spec 020 F2, T-3): el webhook de Openpay. Ni sesión ni `Origin` (Openpay no es un navegador): la cuida
 * `PasarelaGuard` con el Basic del webhook (404 con el modo apagado). Sin la transacción de la petición: llama a Openpay por HTTP.
 */
export const Pasarela = () => applyDecorators(SetMetadata('pasarela', true), SinTransaccion());

/** La ruta que escribe la frase del día (spec 056, E5). Ni sesión ni `Origin` (la llama una tarea programada): la cuida `FraseGuard` con su llave. */
export const Frase = () => applyDecorators(SetMetadata('frase', true), SinTransaccion());
