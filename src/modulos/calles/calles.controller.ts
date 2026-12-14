import { Body, Controller, Get, HttpCode, Injectable, Module, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import { In, Not } from 'typeorm';
import { CalleDto, CrearCalleDto, EditarCalleDto, TransferenciaCalleDto, TransferirCalleDto, UnidadTransferidaDto } from './calles.dto';
import { Permiso } from '../../comun/decoradores';
import { ErrorApi } from '../../comun/error-api';
import { normalizarEdificio, normalizarInterior, normalizarTexto } from '../../core/unidad';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { Calle, Unidad } from '../../db/entidades';
import { BitacoraService } from '../bitacora/bitacora.service';
import { UnidadesModule, UnidadesService } from '../unidades/unidades.controller';
import { esUnicoDuplicado } from '../usuarios/usuarios.service';

const dto = (c: Pick<Calle, 'id' | 'nombre' | 'claveCorta'>, unidades: number): CalleDto => ({ id: c.id, nombre: c.nombre, claveCorta: c.claveCorta, unidades });
const vistaBitacora = (c: Pick<Calle, 'id' | 'nombre' | 'claveCorta'>) => ({ id: c.id, nombre: c.nombre, claveCorta: c.claveCorta });
const NO_ENCONTRADO = () => new ErrorApi(404, 'NO_ENCONTRADO', 'No se encontró lo que buscas.');

interface Conflicto {
  unidadId: string;
  clave: string;
  claveDestino: string;
  existente: { id: string; clave: string };
}
const EN_CONFLICTO = (conflictos: Conflicto[]) =>
  new ErrorApi(409, 'UNIDADES_EN_CONFLICTO', 'Algunas unidades chocan con claves que ya existen: no se movió nada.', { detalles: { conflictos } });

@Injectable()
export class CallesService {
  constructor(
    private readonly contexto: ContextoSolicitud,
    private readonly bitacora: BitacoraService,
    private readonly unidades: UnidadesService,
  ) {}

  private get privadaId(): string {
    return this.contexto.sesion().privadaActivaId as string;
  }

  /** Solo las calles activas: una calle en baja no se ve ni se edita (spec 004, R-1). `bloquear`: FOR UPDATE (spec 009, N3). */
  private async activa(id: string, bloquear = false): Promise<Calle> {
    const q = this.contexto.manager().createQueryBuilder(Calle, 'c').where('c.id = :id AND c.privadaId = :p AND c.estado = :e', { id, p: this.privadaId, e: 'activa' });
    const c = await (bloquear ? q.setLock('pessimistic_write') : q).getOne();
    if (!c) throw NO_ENCONTRADO();
    return c;
  }

  private async unidadesActivas(calleId: string): Promise<number> {
    return this.contexto.manager().countBy(Unidad, { calleId, privadaId: this.privadaId, estado: 'activa' });
  }

  async listar(): Promise<CalleDto[]> {
    const m = this.contexto.manager();
    const filas = await m.find(Calle, { where: { privadaId: this.privadaId, estado: 'activa' }, order: { nombre: 'ASC' } });
    const conteos = await m
      .createQueryBuilder(Unidad, 'u')
      .select('u.calleId', 'calleId')
      .addSelect('COUNT(*)::int', 'n')
      .where('u.privadaId = :p AND u.estado = :e', { p: this.privadaId, e: 'activa' })
      .groupBy('u.calleId')
      .getRawMany<{ calleId: string; n: number }>();
    const porCalle = new Map(conteos.map((x) => [x.calleId, Number(x.n)]));
    return filas.map((c) => dto(c, porCalle.get(c.id) ?? 0));
  }

  async crear(d: CrearCalleDto): Promise<CalleDto> {
    const s = this.contexto.sesion();
    const nueva = { nombre: d.nombre.trim(), nombreNorm: normalizarTexto(d.nombre), claveCorta: d.claveCorta.toUpperCase() };
    try {
      const id = (await this.contexto.manager().insert(Calle, { ...nueva, empresaId: s.empresaId as string, privadaId: s.privadaActivaId as string, creadoPor: s.usuarioId })).identifiers[0].id as string;
      await this.bitacora.registrar({ entidad: 'calle', entidadId: id, privadaId: s.privadaActivaId, accion: 'crear', despues: vistaBitacora({ id, ...nueva }) });
      return dto({ id, ...nueva }, 0);
    } catch (e) {
      if (esUnicoDuplicado(e)) throw new ErrorApi(409, 'CALLE_DUPLICADA', 'Ya existe una calle con ese nombre.');
      throw e;
    }
  }

  async editar(id: string, d: EditarCalleDto): Promise<CalleDto> {
    const m = this.contexto.manager();
    const s = this.contexto.sesion();
    // FOR UPDATE antes de contar (review 009, R-c): un alta concurrente (FOR SHARE) termina antes y se cuenta, o espera al cambio de clave corta.
    const actual = await this.activa(id, true);
    const nombre = d.nombre?.trim() ?? actual.nombre;
    const cambios = { nombre, nombreNorm: normalizarTexto(nombre), claveCorta: d.claveCorta?.toUpperCase() ?? actual.claveCorta };
    const unidades = await this.unidadesActivas(id);
    // La clave de cada unidad se armó con la clave corta (D4-1 b): cambiarla con unidades activas las desalinearía.
    if (cambios.claveCorta !== actual.claveCorta && unidades > 0) {
      throw new ErrorApi(409, 'CALLE_CON_UNIDADES', `La calle tiene ${unidades} unidades: no se puede cambiar su clave corta.`, { detalles: { unidades } });
    }
    try {
      await m.update(Calle, { id }, { ...cambios, actualizadoEn: new Date(), actualizadoPor: s.usuarioId });
    } catch (e) {
      if (esUnicoDuplicado(e)) throw new ErrorApi(409, 'CALLE_DUPLICADA', 'Ya existe una calle con ese nombre.');
      throw e;
    }
    // La búsqueda de la unidad incluye el nombre de la calle; se arma igual que en el alta de la unidad.
    if (cambios.nombre !== actual.nombre) {
      for (const u of await m.find(Unidad, { where: { calleId: id, privadaId: this.privadaId }, order: { id: 'ASC' } })) {
        const busqueda = normalizarTexto(`${cambios.nombre} ${normalizarEdificio(u.edificio ?? '')} ${normalizarInterior(u.interior)}`);
        if (busqueda !== u.busqueda) await m.update(Unidad, { id: u.id }, { busqueda });
      }
    }
    await this.bitacora.registrar({ entidad: 'calle', entidadId: id, privadaId: s.privadaActivaId, accion: 'editar', antes: vistaBitacora(actual), despues: vistaBitacora({ id, ...cambios }) });
    return dto({ id, ...cambios }, unidades);
  }

  /**
   * Baja lógica (spec 004, R-1): solo sin unidades activas; el nombre queda libre para otra calle.
   * La calle se bloquea FOR UPDATE (spec 009, N3): el alta de unidad la lee FOR SHARE, así que o el alta termina antes y aquí
   * se cuenta (409), o espera a la baja y ya no encuentra la calle (404).
   */
  async baja(id: string): Promise<CalleDto> {
    const s = this.contexto.sesion();
    const actual = await this.activa(id, true);
    const unidades = await this.unidadesActivas(id);
    if (unidades > 0) throw new ErrorApi(409, 'CALLE_CON_UNIDADES', `La calle tiene ${unidades} unidades: no se puede eliminar.`, { detalles: { unidades } });
    await this.contexto.manager().update(Calle, { id }, { estado: 'baja', actualizadoEn: new Date(), actualizadoPor: s.usuarioId });
    await this.bitacora.registrar({ entidad: 'calle', entidadId: id, privadaId: s.privadaActivaId, accion: 'baja', antes: { ...vistaBitacora(actual), estado: 'activa' }, despues: { estado: 'baja' } });
    return dto(actual, 0);
  }

  /**
   * Spec 009 (R-1 a R-3): mueve todas las unidades activas a otra calle, todo o nada. Orden de bloqueo: las dos calles
   * FOR UPDATE por id y luego las unidades FOR UPDATE por id; el alta de unidad toma la calle FOR SHARE y espera.
   * Los titulares, TAGs y tickets apuntan a la unidad por id: no se tocan.
   */
  async transferir(id: string, d: TransferirCalleDto): Promise<TransferenciaCalleDto> {
    const origenId = id.toLowerCase();
    const destinoId = d.calleDestinoId.toLowerCase();
    if (origenId === destinoId) {
      throw new ErrorApi(400, 'VALIDACION', 'Hay datos inválidos en la solicitud.', { campos: [{ campo: 'calleDestinoId', codigo: 'invalido', mensaje: 'La calle destino debe ser otra.' }] });
    }
    const m = this.contexto.manager();
    const s = this.contexto.sesion();
    const calles = await m
      .createQueryBuilder(Calle, 'c')
      .setLock('pessimistic_write')
      .where('c.id IN (:...ids) AND c.privadaId = :p AND c.estado = :e', { ids: [origenId, destinoId], p: this.privadaId, e: 'activa' })
      .orderBy('c.id')
      .getMany();
    const origen = calles.find((c) => c.id === origenId);
    const destino = calles.find((c) => c.id === destinoId);
    if (!origen || !destino) throw NO_ENCONTRADO();
    const aMover = await m
      .createQueryBuilder(Unidad, 'u')
      .setLock('pessimistic_write')
      .where('u.calleId = :c AND u.privadaId = :p AND u.estado = :e', { c: origenId, p: this.privadaId, e: 'activa' })
      .orderBy('u.id')
      .getMany();

    // Clave y búsqueda con la misma lógica del alta y la edición de la unidad.
    const nuevas: { u: Unidad; clave: string; busqueda: string }[] = [];
    for (const u of aMover) {
      const { clave, busqueda } = await this.unidades.datos(destinoId, u.edificio, u.interior);
      nuevas.push({ u, clave, busqueda });
    }

    // Choques (P3 = todo o nada): contra todas las claves de la privada, también las de unidades en baja (el único no es
    // parcial), sin contar las que se mueven; y dentro del propio lote.
    const existentes = aMover.length
      ? await m.find(Unidad, { where: { privadaId: this.privadaId, clave: In(nuevas.map((n) => n.clave)), id: Not(In(aMover.map((u) => u.id))) } })
      : [];
    const ocupadas = new Map(existentes.map((x) => [x.clave, { id: x.id, clave: x.clave }]));
    const conflictos: Conflicto[] = [];
    for (const n of nuevas) {
      const existente = ocupadas.get(n.clave);
      if (existente) conflictos.push({ unidadId: n.u.id, clave: n.u.clave, claveDestino: n.clave, existente });
      else ocupadas.set(n.clave, { id: n.u.id, clave: n.u.clave });
    }
    if (conflictos.length) throw EN_CONFLICTO(conflictos);

    const movidas: UnidadTransferidaDto[] = [];
    try {
      for (const n of nuevas) {
        await m.update(Unidad, { id: n.u.id }, { calleId: destinoId, clave: n.clave, busqueda: n.busqueda, actualizadoEn: new Date(), actualizadoPor: s.usuarioId });
        await this.bitacora.registrar({
          entidad: 'unidad', entidadId: n.u.id, privadaId: this.privadaId, accion: 'editar',
          antes: { clave: n.u.clave, calleId: origenId }, despues: { clave: n.clave, calleId: destinoId },
        });
        movidas.push({ id: n.u.id, claveAntes: n.u.clave, claveDespues: n.clave });
      }
    } catch (e) {
      // Una unidad que entró a la vez con la misma clave por otra calle (la clave corta no es única entre calles).
      if (esUnicoDuplicado(e)) throw EN_CONFLICTO([]);
      throw e;
    }
    await this.bitacora.registrar({ entidad: 'calle', entidadId: origenId, privadaId: this.privadaId, accion: 'transferir', despues: { calleDestinoId: destinoId, unidades: movidas.length } });
    if (d.darDeBaja) await this.baja(origenId);
    return {
      origen: dto(origen, await this.unidadesActivas(origenId)),
      destino: dto(destino, await this.unidadesActivas(destinoId)),
      unidades: movidas,
      origenEnBaja: !!d.darDeBaja,
    };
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

  /**
   * Mueve todas las unidades activas a `calleDestinoId` y, con `darDeBaja`, da de baja el origen (spec 009).
   * 400 `VALIDACION` (`calleDestinoId`) si el destino es el origen; 404 si alguna calle no está activa en la privada;
   * 409 `UNIDADES_EN_CONFLICTO` (`detalles.conflictos: [{unidadId, clave, claveDestino, existente: {id, clave}}]`) sin mover nada.
   */
  @Post(':id/transferir')
  @HttpCode(200)
  @Permiso('config.administrar')
  @ApiOkResponse({ type: TransferenciaCalleDto })
  transferir(@Param('id', ParseUUIDPipe) id: string, @Body() d: TransferirCalleDto): Promise<TransferenciaCalleDto> {
    return this.calles.transferir(id, d);
  }
}

@Module({ imports: [UnidadesModule], controllers: [CallesController], providers: [CallesService] })
export class CallesModule {}
