import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import type { Accion } from '../core/matriz';
import type { SesionActual } from './sesion';

/** Ruta sin sesión (entrar, salir, health). */
export const Publico = () => SetMetadata('publico', true);
/** Ruta que se puede usar sin haber elegido privada activa (si no, responde 409 ELEGIR_PRIVADA). */
export const SinPrivada = () => SetMetadata('sinPrivada', true);
/** Acción de la matriz (`core/matriz.ts`) que exige la ruta. */
export const Permiso = (accion: Accion) => SetMetadata('permiso', accion);

export const Sesion = createParamDecorator((_: unknown, ctx: ExecutionContext): SesionActual => ctx.switchToHttp().getRequest().sesion);
