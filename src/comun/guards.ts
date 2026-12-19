import { CanActivate, ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import type { AlcanceBot } from '../core/bot';
import { Accion, puede, ROLES } from '../core/matriz';
import { AccesoDb } from '../db/acceso';
import { AccesoResidenteDb } from '../db/acceso-residente';
import { CONFIG } from '../db/db.module';
import type { Config } from './config';
import { ErrorApi } from './error-api';
import { tokenDeBot } from './bot-firma';
import { sha256 } from './sha256';
import { leerCookie, NOMBRE_COOKIE, NOMBRE_COOKIE_RESIDENTE, SesionActual, SesionResidente, tokenResidente } from './sesion';

export { sha256 };

const ESCRITURA = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * CSRF: además de SameSite=Strict, toda escritura debe venir del origen de la web. En las rutas de residente solo aplica
 * cuando viene la cookie del residente (spec 020, T-4): la app manda un Bearer y no manda Origin.
 */
@Injectable()
export class OrigenGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  canActivate(ctx: ExecutionContext): boolean {
    const req = ctx.switchToHttp().getRequest<Request>();
    // Spec 022: el bot (n8n) no es un navegador; lo cuida `BotGuard` (Bearer propio, sin X-Forwarded-For).
    if (this.reflector.getAllAndOverride<string>('bot', [ctx.getHandler(), ctx.getClass()])) return true;
    // Sin la cookie del residente no hay CSRF que cuidar: el Bearer lo pone la app, nunca el navegador por su cuenta.
    if (this.reflector.getAllAndOverride<boolean>('residente', [ctx.getHandler(), ctx.getClass()]) && !leerCookie(req.headers.cookie, NOMBRE_COOKIE_RESIDENTE)) return true;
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
    if (this.reflector.getAllAndOverride<boolean>('residente', destinos)) return true; // aquí solo vale la cookie del panel, nunca la del residente
    if (this.reflector.getAllAndOverride<string>('bot', destinos)) return true; // spec 022: lo autentica `BotGuard`

    const req = ctx.switchToHttp().getRequest<Request & { sesion?: SesionActual }>();
    const token = leerCookie(req.headers.cookie, NOMBRE_COOKIE);
    const tokenSha256 = token ? sha256(token) : null;
    const s = tokenSha256 ? await this.acceso.resolverSesion(tokenSha256, this.config.sesionInactividadHoras) : null;
    if (!s || !tokenSha256) throw new ErrorApi(401, 'NO_AUTENTICADO', 'Inicia sesión para continuar.');
    req.sesion = { ...s, tokenSha256 };

    if (!s.privadaActivaId && !this.reflector.getAllAndOverride<boolean>('sinPrivada', destinos)) {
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
 * Rutas `@Residente()` (spec 002 y 020): apagadas con 404 si RESIDENTES_HABILITADO es falso; las no públicas exigen
 * `Authorization: Bearer` (app) o la cookie `__Host-keyloop-residente` (web) y ponen `req.residente`. Cada token solo
 * vale por el canal con el que se creó. Ni el Bearer ni la cookie del residente sirven en el panel (SesionGuard solo
 * busca `__Host-keyloop`), y la cookie del panel no sirve aquí.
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
    const t = tokenResidente(req.headers);
    const tokenSha256 = t ? sha256(t.token) : null;
    const s = t && tokenSha256 ? await this.acceso.resolverSesion(tokenSha256, t.canal, this.config.residenteSesion) : null;
    if (!s || !t || !tokenSha256) throw new ErrorApi(401, 'NO_AUTENTICADO', 'Inicia sesión para continuar.');
    if (s.titulares.length === 0) {
      await this.acceso.cerrarSesion(tokenSha256); // REQ-R16: sin titulares la sesión se cierra
      throw new ErrorApi(401, 'SIN_TITULARES', 'Este celular no está registrado. Acércate a la caja para darlo de alta.');
    }
    const titular = s.titulares.find((t) => t.id === s.titularActivoId) ?? null;
    if (!titular && !this.reflector.getAllAndOverride<boolean>('sinTitular', destinos)) {
      throw new ErrorApi(409, 'ELEGIR_TITULAR', 'Elige qué titular quieres ver.');
    }
    req.residente = { sesionId: s.sesionId, tokenSha256, cuentaId: s.cuentaId, celular: s.celular, canal: t.canal, titulares: s.titulares, titular };
    return true;
  }
}

/**
 * Rutas `@Bot(alcance)` (spec 022, T-1): apagadas con 404 si BOT_MODO=apagado. Exigen `Authorization: Bearer` cuyo SHA-256 sea uno de
 * BOT_TOKENS_SHA256 (comparación en tiempo constante) y con el alcance de la ruta. n8n llama por la red interna, así que una petición con
 * `X-Forwarded-For` vino por el proxy público y se rechaza aunque traiga el token.
 */
@Injectable()
export class BotGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  canActivate(ctx: ExecutionContext): boolean {
    const alcance = this.reflector.getAllAndOverride<AlcanceBot | undefined>('bot', [ctx.getHandler(), ctx.getClass()]);
    if (!alcance) return true;
    if (this.config.bot.modo !== 'activo') throw new ErrorApi(404, 'NO_ENCONTRADO', 'No se encontró lo que buscas.');
    const req = ctx.switchToHttp().getRequest<Request>();
    if (req.headers['x-forwarded-for'] !== undefined) throw new ErrorApi(403, 'BOT_SOLO_RED_INTERNA', 'Esta ruta solo se usa desde la red interna.');
    const token = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? '')?.[1];
    const i = token ? tokenDeBot(token, this.config.bot.tokens.map((t) => t.sha256)) : -1;
    if (i < 0) throw new ErrorApi(401, 'NO_AUTENTICADO', 'Token del bot inválido.');
    if (!this.config.bot.tokens[i].alcances.includes(alcance)) throw new ErrorApi(403, 'SIN_PERMISO', 'El token del bot no tiene ese alcance.', { detalles: { alcance } });
    return true;
  }
}
