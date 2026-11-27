import { Body, Controller, Get, Injectable, Module, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import { CalleDto, CrearCalleDto, EditarCalleDto } from './calles.dto';
import { Permiso } from '../../comun/decoradores';
import { ErrorApi } from '../../comun/error-api';
import { normalizarTexto } from '../../core/unidad';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { Calle } from '../../db/entidades';
import { BitacoraService } from '../bitacora/bitacora.service';
import { esUnicoDuplicado } from '../usuarios/usuarios.service';

const dto = (c: Calle): CalleDto => ({ id: c.id, nombre: c.nombre, claveCorta: c.claveCorta });

@Injectable()
export class CallesService {
  constructor(
    private readonly contexto: ContextoSolicitud,
    private readonly bitacora: BitacoraService,
  ) {}

  async listar(): Promise<CalleDto[]> {
    const filas = await this.contexto.manager().find(Calle, { where: { privadaId: this.contexto.sesion().privadaActivaId as string }, order: { nombre: 'ASC' } });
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
    const actual = await m.findOneBy(Calle, { id, privadaId: s.privadaActivaId as string });
    if (!actual) throw new ErrorApi(404, 'NO_ENCONTRADO', 'No se encontró lo que buscas.');
    const nombre = d.nombre?.trim() ?? actual.nombre;
    const cambios = { nombre, nombreNorm: normalizarTexto(nombre), claveCorta: d.claveCorta?.toUpperCase() ?? actual.claveCorta };
    try {
      await m.update(Calle, { id }, { ...cambios, actualizadoEn: new Date(), actualizadoPor: s.usuarioId });
    } catch (e) {
      if (esUnicoDuplicado(e)) throw new ErrorApi(409, 'CALLE_DUPLICADA', 'Ya existe una calle con ese nombre.');
      throw e;
    }
    await this.bitacora.registrar({ entidad: 'calle', entidadId: id, privadaId: s.privadaActivaId, accion: 'editar', antes: dto(actual), despues: dto({ id, ...cambios } as Calle) });
    return dto({ id, ...cambios } as Calle);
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
}

@Module({ controllers: [CallesController], providers: [CallesService] })
export class CallesModule {}
