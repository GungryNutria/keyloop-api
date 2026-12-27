import { Body, Controller, Get, HttpCode, Inject, Injectable, Module, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import { In } from 'typeorm';
import type { Config } from '../../comun/config';
import { Permiso } from '../../comun/decoradores';
import { ErrorApi } from '../../comun/error-api';
import { claveUnidad, normalizarEdificio, normalizarInterior, normalizarTexto } from '../../core/unidad';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { CONFIG } from '../../db/db.module';
import { Calle, Tag, Titular, Unidad, Vehiculo } from '../../db/entidades';
import { BitacoraService } from '../bitacora/bitacora.service';
import { altasAnuladas, contextoEstado, ultimaAsignacion, vistaTag } from '../titulares/estado-tags';
import { aplicarSuspensionCasa, bloquearSuspensionCasa } from '../titulares/suspension';
import { cubiertoPorCasa } from '../../core/casa';
import type { EstadoAdmin, TipoTitular } from '../../core/tipos';
import { ReanudarDto } from '../titulares/titulares.dto';
import { modalidadCobro, vistaCasa } from './casa';
import { CambiarEstadoUnidadDto, CrearUnidadDto, EditarUnidadDto, UnidadCreadaDto, UnidadFichaDto } from './unidades.dto';

const NO_ENCONTRADO = () => new ErrorApi(404, 'NO_ENCONTRADO', 'No se encontró lo que buscas.');

/** Unidades (REQ-111 a REQ-113): la clave es `<calle>-<edificio>-<interior>` y es única por privada. */
@Injectable()
export class UnidadesService {
  constructor(
    private readonly contexto: ContextoSolicitud,
    private readonly bitacora: BitacoraService,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  private get m() {
    return this.contexto.manager();
  }
  private get privadaId(): string {
    return this.contexto.sesion().privadaActivaId as string;
  }

  /** También la usa la transferencia de calle (spec 009, R-2): misma clave y búsqueda que el alta y la edición. */
  async datos(calleId: string, edificio: string | undefined | null, interior: string) {
    // Una calle en baja no recibe unidades (spec 004, R-1).
    // FOR SHARE (spec 009, N3): una baja o transferencia en curso (FOR UPDATE) termina antes; si dio de baja la calle, aquí no se encuentra.
    const calle = await this.m.findOne(Calle, { where: { id: calleId, privadaId: this.privadaId, estado: 'activa' }, lock: { mode: 'pessimistic_read' } });
    if (!calle) throw NO_ENCONTRADO();
    const edificioNorm = normalizarEdificio(edificio ?? '');
    const interiorNorm = normalizarInterior(interior);
    if (interiorNorm === '') {
      throw new ErrorApi(400, 'VALIDACION', 'Hay datos inválidos en la solicitud.', { campos: [{ campo: 'interior', codigo: 'invalido', mensaje: 'El depto o casa es obligatorio.' }] });
    }
    return {
      calleId,
      edificio: edificio?.trim() || null,
      interior: interior.trim(),
      clave: claveUnidad(calle.claveCorta, edificioNorm, interiorNorm),
      busqueda: normalizarTexto(`${calle.nombre} ${edificioNorm} ${interiorNorm}`),
    };
  }

  private async sinDuplicado(clave: string, excepto?: string): Promise<void> {
    const otra = await this.m.findOneBy(Unidad, { privadaId: this.privadaId, clave });
    if (otra && otra.id !== excepto) {
      throw new ErrorApi(409, 'UNIDAD_DUPLICADA', `Ya existe la unidad ${otra.clave}.`, { detalles: { existente: { id: otra.id, clave: otra.clave } } });
    }
  }

  async crear(d: CrearUnidadDto): Promise<UnidadCreadaDto> {
    const s = this.contexto.sesion();
    const datos = await this.datos(d.calleId, d.edificio, d.interior);
    if (normalizarEdificio(d.edificio) === '') {
      throw new ErrorApi(400, 'VALIDACION', 'Hay datos inválidos en la solicitud.', { campos: [{ campo: 'edificio', codigo: 'invalido', mensaje: 'El edificio es obligatorio.' }] });
    }
    await this.sinDuplicado(datos.clave);
    const id = (await this.m.insert(Unidad, { ...datos, empresaId: s.empresaId as string, privadaId: this.privadaId, creadoPor: s.usuarioId })).identifiers[0].id as string;
    await this.bitacora.registrar({ entidad: 'unidad', entidadId: id, privadaId: this.privadaId, accion: 'crear', despues: { clave: datos.clave } });
    return { id, clave: datos.clave };
  }

  async editar(id: string, d: EditarUnidadDto): Promise<UnidadCreadaDto> {
    const actual = await this.m.findOneBy(Unidad, { id, privadaId: this.privadaId });
    if (!actual) throw NO_ENCONTRADO();
    // Como en el alta (Q-43): si se manda el edificio, no puede ir vacío. Las unidades importadas sin edificio siguen editables sin tocarlo.
    if (d.edificio !== undefined && normalizarEdificio(d.edificio) === '') {
      throw new ErrorApi(400, 'VALIDACION', 'Hay datos inválidos en la solicitud.', { campos: [{ campo: 'edificio', codigo: 'invalido', mensaje: 'El edificio es obligatorio.' }] });
    }
    const datos = await this.datos(d.calleId ?? actual.calleId, d.edificio ?? actual.edificio, d.interior ?? actual.interior);
    await this.sinDuplicado(datos.clave, id);
    await this.m.update(Unidad, { id }, { ...datos, actualizadoEn: new Date(), actualizadoPor: this.contexto.sesion().usuarioId });
    await this.bitacora.registrar({ entidad: 'unidad', entidadId: id, privadaId: this.privadaId, accion: 'editar', antes: { clave: actual.clave }, despues: { clave: datos.clave } });
    return { id, clave: datos.clave };
  }

  /**
   * Spec 019: reanudar la casa (privada por casa). Suspender ya no es directo: va por solicitud (`POST /unidades/:id/solicitar-suspension`)
   * y se ejecuta al aprobarla. Bloqueo, reglas y escritura en `titulares/suspension.ts` (la unidad es la fuente y `espejarCasa` la
   * copia a sus TAGs cubiertos en la misma transacción).
   */
  /** Spec 036 (M1): `POST /unidades/:id/reanudar` (`tag.reanudar`): como `cambiarEstado('reanudar')`, con 409 `YA_REANUDADO` y 403 si la cuota es $0 y quien pide no tiene `tag.estadoAdmin` (el cajero; el supervisor y el administrador sí). Cubierto y además $0: manda «cubierto» y el cajero sí puede. */
  async reanudarDirecto(id: string, d: ReanudarDto): Promise<UnidadFichaDto> {
    const b = await bloquearSuspensionCasa(this.m, this.privadaId, this.config, id, 'reanudar', d, { rol: this.contexto.sesion().rol });
    await aplicarSuspensionCasa(this.m, this.bitacora, this.privadaId, b, 'reanudar', { usuarioId: this.contexto.sesion().usuarioId });
    return this.ficha(id);
  }

  async cambiarEstado(id: string, d: CambiarEstadoUnidadDto): Promise<UnidadFichaDto> {
    if (d.accion === 'suspender') {
      if (!(await this.m.existsBy(Unidad, { id, privadaId: this.privadaId }))) throw NO_ENCONTRADO();
      throw new ErrorApi(422, 'SUSPENDER_CON_SOLICITUD', 'La suspensión se solicita y la aprueba un supervisor o administrador (Solicitudes).');
    }
    const b = await bloquearSuspensionCasa(this.m, this.privadaId, this.config, id, d.accion, d);
    await aplicarSuspensionCasa(this.m, this.bitacora, this.privadaId, b, d.accion, { usuarioId: this.contexto.sesion().usuarioId });
    return this.ficha(id);
  }

  /** REQ-113: los titulares de la unidad con sus TAGs y su estado de cobranza. */
  async ficha(id: string): Promise<UnidadFichaDto> {
    const u = await this.m.findOneBy(Unidad, { id, privadaId: this.privadaId });
    if (!u) throw NO_ENCONTRADO();
    const ce = await contextoEstado(this.m, this.privadaId, this.config);
    const calle = await this.m.findOneByOrFail(Calle, { id: u.calleId });
    const titulares = await this.m.find(Titular, { where: { unidadId: id }, order: { nombre: 'ASC' } });
    const todos = await this.m.find(Tag, { where: { unidadId: id }, order: { numero: 'ASC', creadoEn: 'ASC' } });
    const tags = ultimaAsignacion(todos);
    const idsVehiculo = tags.map((x) => x.vehiculoId).filter((x): x is string => !!x);
    const vehiculos = idsVehiculo.length ? await this.m.find(Vehiculo, { where: { id: In(idsVehiculo) } }) : [];
    const anulados = await altasAnuladas(this.m, tags);
    // Spec 008: en cobro por casa, el estado de la casa (también para Cambiar tipo, P-15) y si cada TAG lo cubre la casa.
    const porCasa = (await modalidadCobro(this.m, this.privadaId)) === 'por_unidad';
    const cubre = (t: Titular, x: Tag): boolean | undefined =>
      porCasa ? cubiertoPorCasa('por_unidad', { tipoTitular: t.tipo as TipoTitular, titularActivo: t.estado === 'activo', unidadId: t.unidadId, sinCobro: x.sinCobro, estadoAdmin: x.estadoAdmin as EstadoAdmin }) : undefined;
    return {
      id: u.id,
      clave: u.clave,
      calle: calle.nombre,
      edificio: u.edificio,
      interior: u.interior,
      titulares: titulares.map((t) => ({ id: t.id, nombre: t.nombre, tipo: t.tipo, estado: t.estado, tags: tags.filter((x) => x.titularId === t.id).map((x) => vistaTag(x, t, ce, vehiculos, todos, cubre(t, x), anulados)) })),
      ...(porCasa ? { casa: vistaCasa(u, ce) } : {}),
    };
  }
}

@Controller('unidades')
export class UnidadesController {
  constructor(private readonly unidades: UnidadesService) {}

  @Post()
  @Permiso('titular.alta')
  @ApiOkResponse({ type: UnidadCreadaDto })
  crear(@Body() d: CrearUnidadDto): Promise<UnidadCreadaDto> {
    return this.unidades.crear(d);
  }

  @Get(':id')
  @Permiso('ticket.cobrar')
  @ApiOkResponse({ type: UnidadFichaDto })
  ficha(@Param('id', ParseUUIDPipe) id: string): Promise<UnidadFichaDto> {
    return this.unidades.ficha(id);
  }

  /** Spec 019: `suspender` / `reanudar` la casa (privada por casa); mismo permiso que el estado de un TAG. */
  @Post(':id/estado')
  @HttpCode(200)
  @Permiso('tag.estadoAdmin')
  @ApiOkResponse({ type: UnidadFichaDto })
  estado(@Param('id', ParseUUIDPipe) id: string, @Body() d: CambiarEstadoUnidadDto): Promise<UnidadFichaDto> {
    return this.unidades.cambiarEstado(id, d);
  }

  @Post(':id/reanudar')
  @HttpCode(200)
  @Permiso('tag.reanudar')
  @ApiOkResponse({ type: UnidadFichaDto })
  reanudar(@Param('id', ParseUUIDPipe) id: string, @Body() d: ReanudarDto): Promise<UnidadFichaDto> {
    return this.unidades.reanudarDirecto(id, d);
  }

  @Patch(':id')
  @Permiso('titular.editar')
  @ApiOkResponse({ type: UnidadCreadaDto })
  editar(@Param('id', ParseUUIDPipe) id: string, @Body() d: EditarUnidadDto): Promise<UnidadCreadaDto> {
    return this.unidades.editar(id, d);
  }
}

@Module({ controllers: [UnidadesController], providers: [UnidadesService], exports: [UnidadesService] })
export class UnidadesModule {}
