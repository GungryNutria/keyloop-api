import { CanActivate, ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { Accion, puede, ROLES } from '../core/matriz';
import { AVISO_PRIVACIDAD_VIGENTE } from '../core/aviso-privacidad';
import { TERMINOS_VIGENTES } from '../core/terminos';
import { AccesoDb } from '../db/acceso';
import { AccesoResidenteDb } from '../db/acceso-residente';
import { CONFIG } from '../db/db.module';
import type { Config } from './config';
import { ErrorApi } from './error-api';
import { basicValido } from './basic-pasarela';
import { bearerValido } from './llave';
import { redDe } from './red';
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
    // Spec 020 F2 (T-3): Openpay no es un navegador ni manda Origin; al webhook lo cuida `PasarelaGuard` (Basic).
    if (this.reflector.getAllAndOverride<boolean>('pasarela', [ctx.getHandler(), ctx.getClass()])) return true;
    if (this.reflector.getAllAndOverride<boolean>('frase', [ctx.getHandler(), ctx.getClass()])) return true; // spec 056 (E5): tampoco la tarea de la frase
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
    if (this.reflector.getAllAndOverride<boolean>('pasarela', destinos)) return true; // spec 020 F2: lo autentica `PasarelaGuard`
    if (this.reflector.getAllAndOverride<boolean>('frase', destinos)) return true; // spec 056 (E5): lo autentica `FraseGuard`

    const req = ctx.switchToHttp().getRequest<Request & { sesion?: SesionActual }>();
    const token = leerCookie(req.headers.cookie, NOMBRE_COOKIE);
    const tokenSha256 = token ? sha256(token) : null;
    // Spec 056 (E4): lo que la pantalla pregunta sola no cuenta como actividad. Las mismas revisiones; solo no se marca.
    const resolver = req.headers['x-sondeo'] === '1' ? 'sondearSesion' : 'resolverSesion';
    const s = tokenSha256 ? await this.acceso[resolver](tokenSha256, this.config.sesionInactividadHoras) : null;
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
 * busca `__Host-keyloop`), y la cookie del panel no sirve aquí. Orden de las compuertas: sesión → SIN_TITULARES → 409 ACEPTAR_AVISO
 * (salvo `@SinAviso()`, spec 023) → 409 ACEPTAR_TERMINOS (también salvo `@SinAviso()`, spec 025 T-5) → 409 ELEGIR_TITULAR (salvo `@SinTitular()`).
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
    // Spec 023 (R-4, R-6): sin la aceptación de la versión vigente, solo `yo`, la aceptación y eliminar la cuenta.
    // Spec 025 (T-5): igual con los términos y condiciones vigentes; las mismas rutas `@SinAviso()` sirven sin ellos.
    const { avisoAceptado, terminosAceptados } = await this.acceso.documentosAceptados(s.cuentaId, AVISO_PRIVACIDAD_VIGENTE.version, TERMINOS_VIGENTES.version);
    const sinAviso = this.reflector.getAllAndOverride<boolean>('sinAviso', destinos);
    if (!avisoAceptado && !sinAviso) throw new ErrorApi(409, 'ACEPTAR_AVISO', 'Acepta el aviso de privacidad para seguir.');
    if (!terminosAceptados && !sinAviso) throw new ErrorApi(409, 'ACEPTAR_TERMINOS', 'Acepta los términos y condiciones para seguir.');
    const titular = s.titulares.find((t) => t.id === s.titularActivoId) ?? null;
    if (!titular && !this.reflector.getAllAndOverride<boolean>('sinTitular', destinos)) {
      throw new ErrorApi(409, 'ELEGIR_TITULAR', 'Elige qué titular quieres ver.');
    }
    req.residente = { sesionId: s.sesionId, tokenSha256, cuentaId: s.cuentaId, celular: s.celular, canal: t.canal, titulares: s.titulares, titular, avisoAceptado, terminosAceptados };
    return true;
  }
}

/**
 * Rutas `@Pasarela()` (spec 020 F2, T-3; patrón del `BotGuard` retirado): 404 con `PAGOS_EN_LINEA_MODO=apagado` (sin llaves no hay nada
 * que confirmar) y 401 sin el Basic del webhook (`OPENPAY_WEBHOOK_USUARIO` y uno de `OPENPAY_WEBHOOK_CLAVE_SHA256`, en tiempo constante).
 * Apagar la privada (`pagos_en_linea_activo`) no lo apaga (S1). El 401 no dice qué falló.
 */
@Injectable()
export class PasarelaGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  canActivate(ctx: ExecutionContext): boolean {
    if (!this.reflector.getAllAndOverride<boolean>('pasarela', [ctx.getHandler(), ctx.getClass()])) return true;
    const w = this.config.pagosEnLinea.webhook;
    if (!w) throw new ErrorApi(404, 'NO_ENCONTRADO', 'No se encontró lo que buscas.');
    const req = ctx.switchToHttp().getRequest<Request>();
    if (!basicValido(req.headers.authorization, w.usuario, w.clavesSha256)) throw new ErrorApi(401, 'NO_AUTENTICADO', 'Credenciales del webhook inválidas.');
    return true;
  }
}

const FALLOS_FRASE = { ventana: 600, max: 20 };

/**
 * La ruta `@Frase()` (spec 056, E5): 404 sin `FRASE_CLAVE_SHA256` y 401 sin una de sus llaves; ninguna otra ruta mira esa llave. Solo cuentan los intentos
 * malos, por red (429 a los 20 en 10 minutos): una llave buena siempre pasa. La llave y la cabecera no van a ningún registro ni error.
 */
@Injectable()
export class FraseGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly limites: AccesoResidenteDb,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (!this.reflector.getAllAndOverride<boolean>('frase', [ctx.getHandler(), ctx.getClass()])) return true;
    const claves = this.config.fraseClavesSha256;
    if (!claves) throw new ErrorApi(404, 'NO_ENCONTRADO', 'No se encontró lo que buscas.');
    const req = ctx.switchToHttp().getRequest<Request>();
    if (bearerValido(req.headers.authorization, claves)) return true;
    const l = await this.limites.limite(`frase:fallo:${redDe(req.ip ?? '')}`, FALLOS_FRASE.ventana, FALLOS_FRASE.max, true);
    if (!l.permitido) throw new ErrorApi(429, 'DEMASIADOS_INTENTOS', 'Demasiados intentos. Espera unos minutos.', { detalles: { reintentarEn: l.reintentarEn } });
    throw new ErrorApi(401, 'NO_AUTENTICADO', 'Llave inválida.');
  }
}
