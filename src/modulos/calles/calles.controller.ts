import { Body, Controller, Get, HttpCode, Injectable, Module, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import { CalleDto, CrearCalleDto, EditarCalleDto } from './calles.dto';
import { Permiso } from '../../comun/decoradores';
import { ErrorApi } from '../../comun/error-api';
import { normalizarEdificio, normalizarInterior, normalizarTexto } from '../../core/unidad';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { Calle, Unidad } from '../../db/entidades';
import { BitacoraService } from '../bitacora/bitacora.service';
import { esUnicoDuplicado } from '../usuarios/usuarios.service';

const dto = (c: Calle): CalleDto => ({ id: c.id, nombre: c.nombre, claveCorta: c.claveCorta });
const NO_ENCONTRADO = () => new ErrorApi(404, 'NO_ENCONTRADO', 'No se encontró lo que buscas.');

@Injectable()
export class CallesService {
  constructor(
    private readonly contexto: ContextoSolicitud,
    private readonly bitacora: BitacoraService,
  ) {}

  private get privadaId(): string {
    return this.contexto.sesion().privadaActivaId as string;
  }

  /** Solo las calles activas: una calle en baja no se ve ni se edita (spec 004, R-1). */
  private async activa(id: string): Promise<Calle> {
    const c = await this.contexto.manager().findOneBy(Calle, { id, privadaId: this.privadaId, estado: 'activa' });
    if (!c) throw NO_ENCONTRADO();
    return c;
  }

  private async unidadesActivas(calleId: string): Promise<number> {
    return this.contexto.manager().countBy(Unidad, { calleId, privadaId: this.privadaId, estado: 'activa' });
  }

  async listar(): Promise<CalleDto[]> {
    const filas = await this.contexto.manager().find(Calle, { where: { privadaId: this.privadaId, estado: 'activa' }, order: { nombre: 'ASC' } });
    return filas.map(dto);
  }

  async crear(d: CrearCalleDto): Promise<CalleDto> {
    const s = this.contexto.sesion();
    const nueva = { nombre: d.nombre.trim(), nombreNorm: normalizarTexto(d.nombre), claveCorta: d.claveCorta.toUpperCase() };
    try {
      const id = (await this.contexto.manager().insert(Calle, { ...nueva, empresaId: s.empresaId as string, privadaId: s.privadaActivaId as string, creadoPor: s.usuarioId })).identifiers[0].id as string;
      await this.bitacora.registrar({ entidad: 'calle', entidadId: id, privadaId: s.privadaActivaId, accion: 'crear', despues: dto({ id, ...nueva } as Calle) });
      return dto({ id, ...nueva } as Calle);
    } catch (e) {
      if (esUnicoDuplicado(e)) throw new ErrorApi(409, 'CALLE_DUPLICADA', 'Ya existe una calle con ese nombre.');
      throw e;
    }
  }

  async editar(id: string, d: EditarCalleDto): Promise<CalleDto> {
    const m = this.contexto.manager();
    const s = this.contexto.sesion();
    const actual = await this.activa(id);
    const nombre = d.nombre?.trim() ?? actual.nombre;
    const cambios = { nombre, nombreNorm: normalizarTexto(nombre), claveCorta: d.claveCorta?.toUpperCase() ?? actual.claveCorta };
    // La clave de cada unidad se armó con la clave corta (D4-1 b): cambiarla con unidades activas las desalinearía.
    if (cambios.claveCorta !== actual.claveCorta) {
      const unidades = await this.unidadesActivas(id);
      if (unidades > 0) throw new ErrorApi(409, 'CALLE_CON_UNIDADES', `La calle tiene ${unidades} unidades: no se puede cambiar su clave corta.`, { detalles: { unidades } });
    }
    try {
      await m.update(Calle, { id }, { ...cambios, actualizadoEn: new Date(), actualizadoPor: s.usuarioId });
    } catch (e) {
      if (esUnicoDuplicado(e)) throw new ErrorApi(409, 'CALLE_DUPLICADA', 'Ya existe una calle con ese nombre.');
      throw e;
    }
    // La búsqueda de la unidad incluye el nombre de la calle; se arma igual que en el alta de la unidad.
    if (cambios.nombre !== actual.nombre) {
      for (const u of await m.find(Unidad, { where: { calleId: id, privadaId: this.privadaId } })) {
        const busqueda = normalizarTexto(`${cambios.nombre} ${normalizarEdificio(u.edificio ?? '')} ${normalizarInterior(u.interior)}`);
        if (busqueda !== u.busqueda) await m.update(Unidad, { id: u.id }, { busqueda });
      }
    }
    await this.bitacora.registrar({ entidad: 'calle', entidadId: id, privadaId: s.privadaActivaId, accion: 'editar', antes: dto(actual), despues: dto({ id, ...cambios } as Calle) });
    return dto({ id, ...cambios } as Calle);
  }

  /** Baja lógica (spec 004, R-1): solo sin unidades activas; el nombre queda libre para otra calle. */
  async baja(id: string): Promise<CalleDto> {
    const s = this.contexto.sesion();
    const actual = await this.activa(id);
    const unidades = await this.unidadesActivas(id);
    if (unidades > 0) throw new ErrorApi(409, 'CALLE_CON_UNIDADES', `La calle tiene ${unidades} unidades: no se puede eliminar.`, { detalles: { unidades } });
    await this.contexto.manager().update(Calle, { id }, { estado: 'baja', actualizadoEn: new Date(), actualizadoPor: s.usuarioId });
    await this.bitacora.registrar({ entidad: 'calle', entidadId: id, privadaId: s.privadaActivaId, accion: 'baja', antes: { ...dto(actual), estado: 'activa' }, despues: { estado: 'baja' } });
    return dto(actual);
  }
}

@Controller('calles')
export class CallesController {
  constructor(private readonly calles: CallesService) {}

  @Get()
  @Permiso('ticket.cobrar')
  @ApiOkResponse({ type: [CalleDto] })
  listar(): Promise<CalleDto[]> {
    return this.calles.listar();
  }

  @Post()
  @Permiso('config.administrar')
  @ApiOkResponse({ type: CalleDto })
  crear(@Body() d: CrearCalleDto): Promise<CalleDto> {
    return this.calles.crear(d);
  }

  @Patch(':id')
  @Permiso('config.administrar')
  @ApiOkResponse({ type: CalleDto })
  editar(@Param('id', ParseUUIDPipe) id: string, @Body() d: EditarCalleDto): Promise<CalleDto> {
    return this.calles.editar(id, d);
  }

  /** 409 `CALLE_CON_UNIDADES` (`detalles.unidades`) si tiene unidades activas; 404 si no existe o ya está en baja. */
  @Post(':id/baja')
  @HttpCode(200)
  @Permiso('config.administrar')
  @ApiOkResponse({ type: CalleDto })
  baja(@Param('id', ParseUUIDPipe) id: string): Promise<CalleDto> {
    return this.calles.baja(id);
  }
}

@Module({ controllers: [CallesController], providers: [CallesService] })
export class CallesModule {}
