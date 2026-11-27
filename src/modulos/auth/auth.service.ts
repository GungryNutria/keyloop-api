import { Inject, Injectable } from '@nestjs/common';
import { hash, verify } from '@node-rs/argon2';
import { randomBytes } from 'node:crypto';
import { DataSource, EntityManager, In } from 'typeorm';
import type { Config } from '../../comun/config';
import { ErrorApi } from '../../comun/error-api';
import { sha256 } from '../../comun/guards';
import type { SesionActual } from '../../comun/sesion';
import { AccesoDb } from '../../db/acceso';
import { conContexto } from '../../db/contexto';
import { CONFIG } from '../../db/db.module';
import { Empresa, Privada } from '../../db/entidades';
import type { SesionVistaDto } from './auth.dto';

const MAX_FALLIDOS = 5;
/** Hash de relleno: el tiempo de una contraseña incorrecta no delata si el usuario existe. */
const HASH_RELLENO = hash('relleno-sin-uso');

@Injectable()
export class AuthService {
  constructor(
    private readonly acceso: AccesoDb,
    @Inject(DataSource) private readonly ds: DataSource,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  /** Entra con usuario y contraseña; devuelve el token de la cookie y la vista de la sesión. */
  async entrar(usuario: string, contrasena: string): Promise<{ token: string; vista: SesionVistaDto }> {
    if ((await this.acceso.fallidosRecientes(usuario)) >= MAX_FALLIDOS) {
      throw new ErrorApi(429, 'DEMASIADOS_INTENTOS', 'Demasiados intentos fallidos; espera 15 minutos.');
    }
    const u = await this.acceso.buscarUsuario(usuario);
    const ok = await verify(u?.hash ?? (await HASH_RELLENO), contrasena).catch(() => false);
    await this.acceso.registrarIntento(usuario, ok && !!u?.activo);
    if (!u || !u.activo || !ok) throw new ErrorApi(401, 'NO_AUTENTICADO', 'Usuario o contraseña incorrectos.');

    const privadaActivaId = u.privadas.length === 1 ? u.privadas[0] : null;
    const token = randomBytes(32).toString('base64url');
    const tokenSha256 = sha256(token);
    await this.acceso.crearSesion(u.id, tokenSha256, privadaActivaId, this.config.sesionVidaMaximaHoras);

    const sesion: SesionActual = {
      sesionId: '',
      tokenSha256,
      usuarioId: u.id,
      nombre: u.nombre,
      rol: u.rol,
      empresaId: u.empresaId,
      privadas: u.privadas,
      privadaActivaId,
    };
    const vista = await conContexto(
      this.ds,
      { empresaId: u.empresaId, privadas: u.privadas, privadaId: privadaActivaId, rol: u.rol },
      (m) => this.vista(m, sesion),
    );
    return { token, vista };
  }

  /** Cambio de contraseña propio: pide la actual (con el mismo límite de intentos que entrar), cierra las demás sesiones y deja bitácora. */
  async cambiarContrasena(sesion: SesionActual, actual: string, nueva: string): Promise<{ sesionesCerradas: number }> {
    const llave = `contrasena:${sesion.usuarioId}`;
    if ((await this.acceso.fallidosRecientes(llave)) >= MAX_FALLIDOS) {
      throw new ErrorApi(429, 'DEMASIADOS_INTENTOS', 'Demasiados intentos fallidos; espera 15 minutos.');
    }
    const guardado = await this.acceso.hashDeSesion(sesion.tokenSha256, this.config.sesionInactividadHoras);
    if (!guardado) throw new ErrorApi(401, 'NO_AUTENTICADO', 'Inicia sesión para continuar.');
    const ok = await verify(guardado, actual).catch(() => false);
    await this.acceso.registrarIntento(llave, ok);
    if (!ok) throw new ErrorApi(422, 'CONTRASENA_INCORRECTA', 'La contraseña actual no es correcta.');
    if (actual === nueva) {
      throw new ErrorApi(400, 'VALIDACION', 'Hay datos inválidos en la solicitud.', { campos: [{ campo: 'nueva', codigo: 'igual', mensaje: 'La contraseña nueva debe ser distinta de la actual.' }] });
    }
    const cerradas = await this.acceso.cambiarContrasena(sesion.tokenSha256, await hash(nueva), this.config.sesionInactividadHoras);
    if (cerradas === null) throw new ErrorApi(401, 'NO_AUTENTICADO', 'Inicia sesión para continuar.');
    return { sesionesCerradas: cerradas };
  }

  async cerrar(token: string | undefined): Promise<void> {
    if (token) await this.acceso.cerrarSesion(sha256(token));
  }

  /** Fija la privada activa; una privada no permitida o de otra empresa responde igual que una inexistente. */
  async elegirPrivada(sesion: SesionActual, privadaId: string): Promise<SesionActual> {
    if (!(await this.acceso.fijarPrivada(sesion.tokenSha256, privadaId))) {
      throw new ErrorApi(404, 'NO_ENCONTRADO', 'No se encontró lo que buscas.');
    }
    return { ...sesion, privadaActivaId: privadaId };
  }

  async vista(m: EntityManager, s: SesionActual): Promise<SesionVistaDto> {
    const empresa = s.empresaId ? await m.findOneBy(Empresa, { id: s.empresaId }) : null;
    const privadas = s.privadas.length ? await m.find(Privada, { where: { id: In(s.privadas) }, select: { id: true, nombre: true }, order: { nombre: 'ASC' } }) : [];
    const activa = privadas.find((p) => p.id === s.privadaActivaId);
    let tieneLogo = false;
    if (activa && s.empresaId) {
      const [{ existe }] = await m.query(
        'SELECT EXISTS (SELECT 1 FROM logos WHERE privada_id = $1 OR (privada_id IS NULL AND empresa_id = $2)) AS existe',
        [activa.id, s.empresaId],
      );
      tieneLogo = existe;
    }
    return {
      usuario: { id: s.usuarioId, nombre: s.nombre, rol: s.rol },
      empresa: empresa ? { id: empresa.id, nombre: empresa.nombre } : null,
      privadas: privadas.map((p) => ({ id: p.id, nombre: p.nombre })),
      privadaActiva: activa ? { id: activa.id, nombre: activa.nombre, tieneLogo } : null,
      requiereElegirPrivada: s.rol !== 'operador' && !activa && privadas.length > 1,
    };
  }
}
