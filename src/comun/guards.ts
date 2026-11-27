import { CanActivate, ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { createHash } from 'node:crypto';
import { Accion, puede, ROLES } from '../core/matriz';
import { AccesoDb } from '../db/acceso';
import { CONFIG } from '../db/db.module';
import type { Config } from './config';
import { ErrorApi } from './error-api';
import { leerCookie, NOMBRE_COOKIE, SesionActual } from './sesion';

export const sha256 = (x: string): string => createHash('sha256').update(x).digest('hex');

const ESCRITURA = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** CSRF: además de SameSite=Strict, toda escritura debe venir del origen de la web. */
@Injectable()
export class OrigenGuard implements CanActivate {
  constructor(@Inject(CONFIG) private readonly config: Config) {}

  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest<Request>();
    if (ESCRITURA.has(req.method) && req.headers.origin !== this.config.appOrigen) {
      throw new ErrorApi(403, 'ORIGEN_INVALIDO', 'El origen de la solicitud no está permitido.');
    }
    return true;
  }
}

@Injectable()
export class SesionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly acceso: AccesoDb,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const destinos = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>('publico', destinos)) return true;

    const req = ctx.switchToHttp().getRequest<Request & { sesion?: SesionActual }>();
    const token = leerCookie(req.headers.cookie, NOMBRE_COOKIE);
    const tokenSha256 = token ? sha256(token) : null;
    const s = tokenSha256 ? await this.acceso.resolverSesion(tokenSha256, this.config.sesionInactividadHoras) : null;
    if (!s || !tokenSha256) throw new ErrorApi(401, 'NO_AUTENTICADO', 'Inicia sesión para continuar.');
    req.sesion = { ...s, tokenSha256 };

    if (s.rol !== 'operador' && !s.privadaActivaId && !this.reflector.getAllAndOverride<boolean>('sinPrivada', destinos)) {
      throw new ErrorApi(409, 'ELEGIR_PRIVADA', 'Elige la privada con la que vas a trabajar.');
    }
    return true;
  }
}

@Injectable()
export class PermisoGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(ctx: ExecutionContext): boolean {
    const accion = this.reflector.getAllAndOverride<Accion | undefined>('permiso', [ctx.getHandler(), ctx.getClass()]);
    if (!accion) return true;
    const sesion = ctx.switchToHttp().getRequest<{ sesion?: SesionActual }>().sesion;
    if (sesion && puede(accion, sesion.rol)) return true;
    throw new ErrorApi(403, 'SIN_PERMISO', 'No tienes permiso para esta acción.', {
      detalles: { accion, rolRequerido: ROLES.filter((r) => puede(accion, r)) },
    });
  }
}
