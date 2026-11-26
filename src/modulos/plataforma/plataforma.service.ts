import { Injectable } from '@nestjs/common';
import { hash } from '@node-rs/argon2';
import { randomUUID } from 'node:crypto';
import { ErrorApi } from '../../comun/error-api';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { Empresa, Privada, SerieFolio, Usuario } from '../../db/entidades';
import { BitacoraService } from '../bitacora/bitacora.service';
import { esUnicoDuplicado } from '../usuarios/usuarios.service';
import type { CrearEmpresaDto, CrearPrivadaDto, EmpresaDto, PrivadaEmpresaDto } from './plataforma.dto';

const NO_ENCONTRADO = () => new ErrorApi(404, 'NO_ENCONTRADO', 'No se encontró lo que buscas.');

function zonaValida(zona: string): boolean {
  try {
    new Intl.DateTimeFormat('es-MX', { timeZone: zona });
    return true;
  } catch {
    return false;
  }
}

/** Operador de la plataforma (principio 5): altas de empresas, su primer administrador y sus privadas. */
@Injectable()
export class PlataformaService {
  constructor(
    private readonly contexto: ContextoSolicitud,
    private readonly bitacora: BitacoraService,
  ) {}

  async listarEmpresas(): Promise<EmpresaDto[]> {
    const filas = await this.contexto.manager().find(Empresa, { order: { nombre: 'ASC' } });
    return filas.map((e) => ({ id: e.id, nombre: e.nombre, estado: e.estado }));
  }

  async crearEmpresa(dto: CrearEmpresaDto): Promise<{ id: string }> {
    const m = this.contexto.manager();
    const id = randomUUID();
    await m.insert(Empresa, { id, nombre: dto.nombre });
    const adminId = randomUUID();
    try {
      await m.insert(Usuario, {
        id: adminId,
        empresaId: id,
        usuario: dto.admin.usuario,
        nombre: dto.admin.nombre,
        rol: 'administrador',
        hash: await hash(dto.admin.contrasenaInicial),
      });
    } catch (e) {
      if (esUnicoDuplicado(e)) throw new ErrorApi(409, 'USUARIO_DUPLICADO', 'Ya existe un usuario con ese nombre de usuario.');
      throw e;
    }
    await this.bitacora.registrar({ entidad: 'empresa', entidadId: id, empresaId: id, accion: 'crear', despues: { nombre: dto.nombre, administrador: dto.admin.usuario } });
    return { id };
  }

  async listarPrivadas(empresaId: string): Promise<PrivadaEmpresaDto[]> {
    const m = this.contexto.manager();
    if (!(await m.existsBy(Empresa, { id: empresaId }))) throw NO_ENCONTRADO();
    const filas = await m.find(Privada, { where: { empresaId }, order: { nombre: 'ASC' } });
    return filas.map((p) => ({ id: p.id, nombre: p.nombre, estado: p.estado, organizacionCarga: p.organizacionCarga }));
  }

  /** REQ-120: la copia de configuración solo viene de una privada de la misma empresa; si no, 404. */
  async crearPrivada(empresaId: string, dto: CrearPrivadaDto): Promise<{ id: string }> {
    const m = this.contexto.manager();
    if (!zonaValida(dto.zonaHoraria)) {
      throw new ErrorApi(400, 'VALIDACION', 'Hay datos inválidos en la solicitud.', {
        campos: [{ campo: 'zonaHoraria', codigo: 'zonaHoraria', mensaje: 'La zona horaria no es válida.' }],
      });
    }
    if (!(await m.existsBy(Empresa, { id: empresaId }))) throw NO_ENCONTRADO();
    if (dto.copiarConfiguracionDe && !(await m.existsBy(Privada, { id: dto.copiarConfiguracionDe, empresaId }))) throw NO_ENCONTRADO();

    const id = randomUUID();
    await m.insert(Privada, {
      id,
      empresaId,
      nombre: dto.nombre,
      organizacionCarga: dto.organizacionCarga,
      zonaHoraria: dto.zonaHoraria,
      modalidadCobro: dto.modalidadCobro,
    });
    await m.insert(SerieFolio, { privadaId: id, empresaId, serie: 'ticket', siguiente: dto.folioInicial });
    if (dto.copiarConfiguracionDe) await m.query('SELECT copiar_configuracion($1, $2)', [dto.copiarConfiguracionDe, id]);
    await this.bitacora.registrar({
      entidad: 'privada',
      entidadId: id,
      empresaId,
      privadaId: null,
      accion: 'crear',
      despues: { nombre: dto.nombre, folioInicial: dto.folioInicial, copiadaDe: dto.copiarConfiguracionDe ?? null },
    });
    return { id };
  }
}
