import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import type { AlcanceBot } from '../core/bot';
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

export const SesionDeResidente = createParamDecorator((_: unknown, ctx: ExecutionContext): SesionResidente => ctx.switchToHttp().getRequest().residente);

/**
 * Ruta (o controlador) del bot de WhatsApp (spec 022): solo con el Bearer del bot (`BotGuard`) y el alcance pedido; sin cookie, sin Origin
 * y sin sesión del panel ni del residente. Apagada (404) con BOT_MODO=apagado.
 */
export const Bot = (alcance: AlcanceBot) => SetMetadata('bot', alcance);
