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
import { altasAnuladas, contextoEstado, estadoConReanudado, vistaTag } from '../titulares/estado-tags';
import { cubiertoPorCasa } from '../../core/casa';
import { pagadoHastaAlReanudar } from '../../core/conversion';
import { normalizarMes, periodoDe } from '../../core/meses';
import { rechazoSuspension } from '../../core/suspendido';
import type { EstadoAdmin, TipoTitular } from '../../core/tipos';
import { bloquearCasa, espejarCasa, modalidadBloqueada, modalidadCobro, vistaCasa } from './casa';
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
   * Spec 019: suspender o reanudar la casa (privada por casa). La unidad es la fuente (`suspendida_desde`, y `pagado_hasta` al
   * reanudar, con `pagadoHastaAlReanudar`) y `espejarCasa` lo copia a sus TAGs cubiertos en la misma transacción. Candados: privada
   * FOR SHARE → unidad FOR NO KEY UPDATE → TAGs cubiertos FOR UPDATE ORDER BY id (`bloquearCasa` 'escribir', como el cobro).
   * Bitácora: la unidad y cada TAG cubierto (así sale en el historial de cada titular).
   */
  async cambiarEstado(id: string, d: CambiarEstadoUnidadDto): Promise<UnidadFichaDto> {
    if ((await modalidadBloqueada(this.m, this.privadaId)) !== 'por_unidad') {
      if (!(await this.m.existsBy(Unidad, { id, privadaId: this.privadaId }))) throw NO_ENCONTRADO();
      throw new ErrorApi(422, 'SUSPENDER_POR_TAG', 'Esta privada cobra por TAG: se suspende cada TAG.');
    }
    const bloqueada = await bloquearCasa(this.m, this.privadaId, id, 'escribir');
    if (!bloqueada) throw NO_ENCONTRADO();
    const { unidad } = bloqueada; // sus TAGs cubiertos ya quedaron FOR UPDATE
    const ce = await contextoEstado(this.m, this.privadaId, this.config);
    const h = periodoDe(ce.hoy, ce.diaInicio);
    const rechazo = rechazoSuspension({ accion: d.accion, motivo: d.motivo, desdePedido: d.desde, periodoHoy: h, desdeActual: unidad.suspendidaDesde, pagadoHasta: unidad.pagadoHasta,
      estadoCobranza: estadoConReanudado({ pagadoHasta: unidad.pagadoHasta, sinCobro: false, reanudado: unidad.reanudadaPeriodo }, ce).estado,
    });
    if (rechazo?.codigo === 'VALIDACION') {
      throw new ErrorApi(400, 'VALIDACION', 'Hay datos inválidos en la solicitud.', { campos: [{ campo: 'desde', codigo: 'invalido', mensaje: rechazo.mensaje }] });
    }
    if (rechazo) throw new ErrorApi(rechazo.estado, rechazo.codigo, rechazo.mensaje, rechazo.codigo === 'MOTIVO_REQUERIDO' ? {} : { detalles: { accion: d.accion } });
    const motivo = (d.motivo as string).trim();
    const s = this.contexto.sesion();
    const mes = (x: string | null) => (x ? normalizarMes(x) : null);
    const antes = { suspendidaDesde: mes(unidad.suspendidaDesde), pagadoHasta: mes(unidad.pagadoHasta) };
    const despues = d.accion === 'suspender'
      ? { suspendidaDesde: h, pagadoHasta: antes.pagadoHasta }
      : { suspendidaDesde: null, pagadoHasta: pagadoHastaAlReanudar(unidad.pagadoHasta, unidad.suspendidaDesde as string, h) };
    await this.m.update(Unidad, { id }, {
      suspendidaDesde: despues.suspendidaDesde ? `${despues.suspendidaDesde}-01` : null, pagadoHasta: despues.pagadoHasta ? `${despues.pagadoHasta}-01` : null,
      ...(d.accion === 'reanudar' ? { reanudadaPeriodo: `${h}-01` } : {}),
      actualizadoEn: new Date(), actualizadoPor: s.usuarioId,
    });
    await this.bitacora.registrar({ entidad: 'unidad', entidadId: id, privadaId: this.privadaId, accion: d.accion, motivo, antes, despues });
    // Solo los TAGs que `espejarCasa` cambió dejan entrada (uno que ya coincidía con la casa no cambió de estado).
    for (const c of await espejarCasa(this.m, this.privadaId, [id], s.usuarioId)) {
      await this.bitacora.registrar({
        entidad: 'tag', entidadId: c.tagId, privadaId: this.privadaId, accion: d.accion, motivo,
        antes: { suspendidoDesde: mes(c.suspendidoAntes), pagadoHasta: mes(c.antes) },
        despues: { suspendidoDesde: mes(c.suspendidoDespues), pagadoHasta: mes(c.despues), unidadId: id, clave: unidad.clave },
      });
    }
    return this.ficha(id);
  }

  /** REQ-113: los titulares de la unidad con sus TAGs y su estado de cobranza. */
  async ficha(id: string): Promise<UnidadFichaDto> {
    const u = await this.m.findOneBy(Unidad, { id, privadaId: this.privadaId });
    if (!u) throw NO_ENCONTRADO();
    const ce = await contextoEstado(this.m, this.privadaId, this.config);
    const calle = await this.m.findOneByOrFail(Calle, { id: u.calleId });
    const titulares = await this.m.find(Titular, { where: { unidadId: id }, order: { nombre: 'ASC' } });
    const tags = await this.m.find(Tag, { where: { unidadId: id }, order: { numero: 'ASC' } });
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
      titulares: titulares.map((t) => ({ id: t.id, nombre: t.nombre, tipo: t.tipo, estado: t.estado, tags: tags.filter((x) => x.titularId === t.id).map((x) => vistaTag(x, ce, vehiculos, tags, cubre(t, x), anulados)) })),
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

  @Patch(':id')
  @Permiso('titular.editar')
  @ApiOkResponse({ type: UnidadCreadaDto })
  editar(@Param('id', ParseUUIDPipe) id: string, @Body() d: EditarUnidadDto): Promise<UnidadCreadaDto> {
    return this.unidades.editar(id, d);
  }
}

@Module({ controllers: [UnidadesController], providers: [UnidadesService], exports: [UnidadesService] })
export class UnidadesModule {}
