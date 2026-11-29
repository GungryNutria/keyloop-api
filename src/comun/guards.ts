import { CanActivate, ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { createHash } from 'node:crypto';
import { Accion, puede, ROLES } from '../core/matriz';
import { AccesoDb } from '../db/acceso';
import { AccesoResidenteDb } from '../db/acceso-residente';
import { CONFIG } from '../db/db.module';
import type { Config } from './config';
import { ErrorApi } from './error-api';
import { leerBearer, leerCookie, NOMBRE_COOKIE, SesionActual, SesionResidente } from './sesion';

export const sha256 = (x: string): string => createHash('sha256').update(x).digest('hex');

const ESCRITURA = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** CSRF: además de SameSite=Strict, toda escritura debe venir del origen de la web. */
@Injectable()
export class OrigenGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  canActivate(ctx: ExecutionContext): boolean {
    // Las rutas de residente no leen cookies y exigen un Authorization que solo pone la app: sin cookie no hay CSRF.
    if (this.reflector.getAllAndOverride<boolean>('residente', [ctx.getHandler(), ctx.getClass()])) return true;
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
    if (this.reflector.getAllAndOverride<boolean>('residente', destinos)) return true; // solo lee la cookie del panel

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

/**
 * Rutas `@Residente()` (spec 002): apagadas con 404 si RESIDENTES_HABILITADO es falso; las no públicas exigen
 * `Authorization: Bearer` (nunca la cookie) y ponen `req.residente`. Un Bearer de residente no sirve en el panel
 * porque SesionGuard solo busca la cookie, y la cookie del panel no sirve aquí.
 */
@Injectable()
export class ResidenteGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly acceso: AccesoResidenteDb,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const destinos = [ctx.getHandler(), ctx.getClass()];
    if (!this.reflector.getAllAndOverride<boolean>('residente', destinos)) return true;
    if (!this.config.residentesHabilitado) throw new ErrorApi(404, 'NO_ENCONTRADO', 'No se encontró lo que buscas.');
    if (this.reflector.getAllAndOverride<boolean>('publico', destinos)) return true;

    const req = ctx.switchToHttp().getRequest<Request & { residente?: SesionResidente }>();
    const token = leerBearer(req.headers.authorization);
    const tokenSha256 = token ? sha256(token) : null;
    const s = tokenSha256 ? await this.acceso.resolverSesion(tokenSha256) : null;
    if (!s || !tokenSha256) throw new ErrorApi(401, 'NO_AUTENTICADO', 'Inicia sesión para continuar.');
    if (s.titulares.length === 0) {
      await this.acceso.cerrarSesion(tokenSha256); // REQ-R16: sin titulares la sesión se cierra
      throw new ErrorApi(401, 'SIN_TITULARES', 'Este correo no está registrado. Acércate a la caja para darlo de alta.');
    }
    const titular = s.titulares.find((t) => t.id === s.titularActivoId) ?? null;
    if (!titular && !this.reflector.getAllAndOverride<boolean>('sinTitular', destinos)) {
      throw new ErrorApi(409, 'ELEGIR_TITULAR', 'Elige qué titular quieres ver.');
    }
    req.residente = { sesionId: s.sesionId, tokenSha256, cuentaId: s.cuentaId, correo: s.correo, titulares: s.titulares, titular };
    return true;
  }
}
