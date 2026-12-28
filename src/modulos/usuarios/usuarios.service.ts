import { Injectable } from '@nestjs/common';
import { hash } from '@node-rs/argon2';
import { randomUUID } from 'node:crypto';
import { In, QueryFailedError } from 'typeorm';
import { ErrorApi } from '../../comun/error-api';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { Privada, Sesion, Usuario, UsuarioPrivada } from '../../db/entidades';
import { BitacoraService } from '../bitacora/bitacora.service';
import { cancelarCodigosDe } from '../firmas/codigos';
import type { CrearUsuarioDto, EditarUsuarioDto, RolEmpresa, UsuarioDto } from './usuarios.dto';

const NO_ENCONTRADO = () => new ErrorApi(404, 'NO_ENCONTRADO', 'No se encontró lo que buscas.');

export function esUnicoDuplicado(e: unknown): boolean {
  return e instanceof QueryFailedError && (e.driverError as { code?: string }).code === '23505';
}

@Injectable()
export class UsuariosService {
  constructor(
    private readonly contexto: ContextoSolicitud,
    private readonly bitacora: BitacoraService,
  ) {}

  async listar(): Promise<UsuarioDto[]> {
    const m = this.contexto.manager();
    const [usuarios, asignaciones] = await Promise.all([m.find(Usuario, { order: { usuario: 'ASC' } }), m.find(UsuarioPrivada)]);
    return usuarios.map((u) => this.vista(u, asignaciones.filter((a) => a.usuarioId === u.id).map((a) => a.privadaId)));
  }

  async crear(dto: CrearUsuarioDto): Promise<UsuarioDto> {
    const m = this.contexto.manager();
    const privadaIds = await this.privadasValidas(dto.rol, dto.privadaIds);
    const u = { id: randomUUID(), usuario: dto.usuario, nombre: dto.nombre, rol: dto.rol, activo: true };
    try {
      await m.insert(Usuario, { ...u, empresaId: this.contexto.sesion().empresaId, hash: await hash(dto.contrasena), creadoPor: this.contexto.sesion().usuarioId });
    } catch (e) {
      if (esUnicoDuplicado(e)) throw new ErrorApi(409, 'USUARIO_DUPLICADO', 'Ya existe un usuario con ese nombre de usuario.');
      throw e;
    }
    await this.asignar(u.id, privadaIds);
    const vista = this.vista(u, privadaIds);
    await this.bitacora.registrar({ entidad: 'usuario', entidadId: u.id, accion: 'crear', despues: vista });
    return vista;
  }

  async editar(id: string, dto: EditarUsuarioDto): Promise<UsuarioDto> {
    const m = this.contexto.manager();
    const actual = await m.findOneBy(Usuario, { id });
    if (!actual) throw NO_ENCONTRADO();
    // Con `actual.id` y no con el de la ruta, que puede venir en mayúsculas.
    if (dto.contrasena !== undefined && actual.id === this.contexto.sesion().usuarioId) {
      throw new ErrorApi(422, 'CONTRASENA_PROPIA', 'Tu propia contraseña no se restablece aquí: usa «Cambiar contraseña», que pide la actual.');
    }
    const asignadas = (await m.findBy(UsuarioPrivada, { usuarioId: id })).map((a) => a.privadaId);
    const antes = this.vista(actual, asignadas);

    const rol = (dto.rol ?? actual.rol) as RolEmpresa;
    const privadaIds = dto.privadaIds !== undefined || dto.rol !== undefined ? await this.privadasValidas(rol, dto.privadaIds ?? asignadas) : asignadas;
    const cambios: Partial<Usuario> = { actualizadoEn: new Date(), actualizadoPor: this.contexto.sesion().usuarioId };
    if (dto.nombre !== undefined) cambios.nombre = dto.nombre;
    if (dto.rol !== undefined) cambios.rol = dto.rol;
    if (dto.activo !== undefined) cambios.activo = dto.activo;
    if (dto.contrasena !== undefined) cambios.hash = await hash(dto.contrasena);
    // Spec 045 (G5): lo que le quita el acceso cancela sus códigos de firma; sin eso, deshacer el cambio los reviviría. Antes de tocar al usuario.
    const por = this.contexto.sesion().usuarioId;
    if (dto.activo === false || dto.contrasena !== undefined) await cancelarCodigosDe(m, actual.id, por);
    else if (rol !== 'administrador' && (dto.privadaIds !== undefined || dto.rol !== undefined)) await cancelarCodigosDe(m, actual.id, por, privadaIds);
    await m.update(Usuario, { id }, cambios);

    if (dto.privadaIds !== undefined || dto.rol !== undefined) {
      await m.delete(UsuarioPrivada, { usuarioId: id });
      await this.asignar(id, privadaIds);
    }
    // AC-58: desactivar, o cambiar la contraseña, cierra sus sesiones.
    const sesionesCerradas = dto.activo === false || dto.contrasena !== undefined ? (await m.delete(Sesion, { usuarioId: id })).affected ?? 0 : 0;

    const despues = this.vista({ ...actual, ...cambios } as Usuario, privadaIds);
    // Restablecer la contraseña es un hecho propio, sin la contraseña ni su hash; si además cambió otro dato, quedan los dos.
    const datos = (u: UsuarioDto) => JSON.stringify({ ...u, privadaIds: [...u.privadaIds].sort() });
    if (dto.contrasena === undefined || datos(antes) !== datos(despues)) {
      await this.bitacora.registrar({ entidad: 'usuario', entidadId: id, accion: 'editar', antes, despues });
    }
    if (dto.contrasena !== undefined) {
      await this.bitacora.registrar({ entidad: 'usuario', entidadId: id, accion: 'restablecer_contrasena', despues: { sesionesCerradas } });
    }
    return despues;
  }

  /** Supervisor y cajero necesitan al menos una privada, y todas deben ser de la empresa (si no, 404). */
  private async privadasValidas(rol: RolEmpresa, ids: string[] | undefined): Promise<string[]> {
    if (rol === 'administrador') return [];
    const unicos = [...new Set(ids ?? [])];
    if (unicos.length === 0) {
      throw new ErrorApi(400, 'VALIDACION', 'Hay datos inválidos en la solicitud.', {
        campos: [{ campo: 'privadaIds', codigo: 'arrayMinSize', mensaje: 'Asigna al menos una privada.' }],
      });
    }
    const existentes = await this.contexto.manager().count(Privada, { where: { id: In(unicos) } });
    if (existentes !== unicos.length) throw NO_ENCONTRADO();
    return unicos;
  }

  private async asignar(usuarioId: string, privadaIds: string[]): Promise<void> {
    if (privadaIds.length === 0) return;
    const empresaId = this.contexto.sesion().empresaId as string;
    await this.contexto.manager().insert(UsuarioPrivada, privadaIds.map((privadaId) => ({ usuarioId, privadaId, empresaId })));
  }

  private vista(u: Pick<Usuario, 'id' | 'usuario' | 'nombre' | 'rol' | 'activo'>, privadaIds: string[]): UsuarioDto {
    return { id: u.id, usuario: u.usuario, nombre: u.nombre, rol: u.rol as RolEmpresa, activo: u.activo, privadaIds };
  }
}
