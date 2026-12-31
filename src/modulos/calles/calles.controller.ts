import { Body, Controller, Get, HttpCode, Injectable, Module, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBody, ApiOkResponse } from '@nestjs/swagger';
import { In, Not } from 'typeorm';
import {
  CalleDto, CalleListaDto, ColoniaDto, ConsultaCallesDto, ConsultaUnidadesDto, CrearCalleDto, EdificiosDeCalleDto, EditarCalleDto, TransferenciaCalleDto, TransferirCalleDto, UnidadDeCalleDto,
  UnidadTransferidaDto,
} from './calles.dto';
import { Permiso } from '../../comun/decoradores';
import { ErrorApi } from '../../comun/error-api';
import { claveCortaLibre, derivarUnidad, normalizarTexto } from '../../core/unidad';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { Calle, Colonia, Edificio, Unidad } from '../../db/entidades';
import { BitacoraService } from '../bitacora/bitacora.service';
import { BajaNivelDto } from '../domicilios/domicilios.dto';
import { candadoDomicilios, darDeBaja, marcarBaja, NO_ENCONTRADO } from '../domicilios/niveles';
import { modalidadBloqueada } from '../unidades/casa';
import { edificioPorNombre, nombresDeEdificios } from '../unidades/edificios';
import { esUnicoDuplicado } from '../usuarios/usuarios.service';

const dto = (c: Pick<Calle, 'id' | 'nombre' | 'claveCorta'>, unidades: number): CalleDto => ({ id: c.id, nombre: c.nombre, claveCorta: c.claveCorta, unidades });
const vistaBitacora = (c: Pick<Calle, 'id' | 'nombre' | 'claveCorta'>) => ({ id: c.id, nombre: c.nombre, claveCorta: c.claveCorta });
/** 2 antes que 10. */
const enOrden = (a: string, b: string): number => a.localeCompare(b, 'es', { numeric: true });

/** `$1`: la privada. Titulares activos por casa, y casas activas con sus titulares por calle. */
const GENTE = "SELECT unidad_id, count(*)::int AS n FROM titulares WHERE privada_id = $1 AND estado = 'activo' AND unidad_id IS NOT NULL GROUP BY 1";
const POR_CALLE = `SELECT c.calle_id, count(*)::int AS n, coalesce(sum(g.n), 0)::int AS r FROM unidades c LEFT JOIN (${GENTE}) g ON g.unidad_id = c.id WHERE c.privada_id = $1 AND c.estado = 'activa' GROUP BY 1`;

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

  /** Spec 058: vacía si la privada no usa colonias. */
  colonias(): Promise<ColoniaDto[]> {
    return this.contexto.manager().query(
      `SELECT o.id, o.nombre, count(c.id)::int AS calles, coalesce(sum(u.n), 0)::int AS unidades, coalesce(sum(u.r), 0)::int AS residentes
       FROM colonias o LEFT JOIN calles c ON c.colonia_id = o.id AND c.estado = 'activa' LEFT JOIN (${POR_CALLE}) u ON u.calle_id = c.id
       WHERE o.privada_id = $1 AND o.estado = 'activa' GROUP BY o.id ORDER BY o.nombre, o.id`,
      [this.privadaId],
    );
  }

  async listar({ coloniaId, detalle }: ConsultaCallesDto): Promise<CalleListaDto[]> {
    const m = this.contexto.manager();
    if (coloniaId && !(await m.existsBy(Colonia, { id: coloniaId, privadaId: this.privadaId, estado: 'activa' }))) throw NO_ENCONTRADO();
    const filas = (await m.query(
      `SELECT c.id, c.nombre, c.clave_corta AS "claveCorta", coalesce(u.n, 0) AS unidades, coalesce(e.n, 0) AS edificios, coalesce(u.r, 0) AS residentes, o.id AS "coloniaId", o.nombre AS colonia
       FROM calles c LEFT JOIN colonias o ON o.id = c.colonia_id
         LEFT JOIN (${POR_CALLE}) u ON u.calle_id = c.id
         LEFT JOIN (SELECT calle_id, count(*)::int AS n FROM edificios WHERE privada_id = $1 AND estado = 'activa' GROUP BY 1) e ON e.calle_id = c.id
       WHERE c.privada_id = $1 AND c.estado = 'activa' AND ($2::uuid IS NULL OR c.colonia_id = $2) ORDER BY c.nombre, o.nombre, c.id`,
      [this.privadaId, coloniaId ?? null],
    )) as Required<CalleListaDto>[];
    return coloniaId || detalle ? filas : filas.map((c) => dto(c, c.unidades));
  }

  /** Spec 058: los edificios activos de la calle con sus casas activas, y cuántas casas no están en uno. */
  async edificios(calleId: string): Promise<EdificiosDeCalleDto> {
    await this.activa(calleId);
    const m = this.contexto.manager();
    const edificios = (await m.query(
      `SELECT e.id, e.nombre, e.dentro_fraccionamiento AS "dentroFraccionamiento", count(u.id)::int AS unidades, coalesce(sum(t.n), 0)::int AS residentes
       FROM edificios e LEFT JOIN unidades u ON u.edificio_id = e.id AND u.privada_id = e.privada_id AND u.calle_id = e.calle_id AND u.estado = 'activa'
         LEFT JOIN (${GENTE}) t ON t.unidad_id = u.id
       WHERE e.privada_id = $1 AND e.calle_id = $2 AND e.estado = 'activa' GROUP BY e.id`,
      [this.privadaId, calleId],
    )) as EdificiosDeCalleDto['edificios'];
    const [sueltas]: { n: number; r: number }[] = await m.query(
      `SELECT count(*)::int AS n, coalesce(sum(t.n), 0)::int AS r FROM unidades u LEFT JOIN (${GENTE}) t ON t.unidad_id = u.id
       WHERE u.privada_id = $1 AND u.calle_id = $2 AND u.estado = 'activa' AND u.edificio_id IS NULL`, [this.privadaId, calleId]);
    return { edificios: edificios.sort((a, b) => enOrden(a.nombre, b.nombre)), sinEdificio: sueltas.n, residentesSinEdificio: sueltas.r };
  }

  /** Spec 058: las casas activas del edificio o, sin él, las de la calle que no están en uno. */
  async unidadesDe(calleId: string, edificioId?: string): Promise<UnidadDeCalleDto[]> {
    await this.activa(calleId);
    const m = this.contexto.manager();
    if (edificioId && !(await m.existsBy(Edificio, { id: edificioId, calleId, privadaId: this.privadaId, estado: 'activa' }))) throw NO_ENCONTRADO();
    const filas = (await m.query(
      `SELECT u.id, u.interior, u.clave, coalesce(t.n, 0) > 0 AS "conResidentes", coalesce(t.n, 0) AS residentes
       FROM unidades u LEFT JOIN (${GENTE}) t ON t.unidad_id = u.id WHERE u.privada_id = $1 AND u.calle_id = $2 AND u.edificio_id IS NOT DISTINCT FROM $3::uuid AND u.estado = 'activa'`,
      [this.privadaId, calleId, edificioId ?? null],
    )) as UnidadDeCalleDto[];
    return filas.sort((a, b) => enOrden(a.interior, b.interior));
  }

  async crear(d: CrearCalleDto): Promise<CalleDto> {
    const s = this.contexto.sesion();
    const m = this.contexto.manager();
    await candadoDomicilios(m, this.privadaId);
    if (d.coloniaId && !(await m.findOne(Colonia, { where: { id: d.coloniaId, privadaId: this.privadaId, estado: 'activa' }, lock: { mode: 'pessimistic_read' } }))) throw NO_ENCONTRADO();
    // También las de baja: sus casas conservan la clave que se armó con ella.
    const claveCorta = d.claveCorta?.toUpperCase() ?? claveCortaLibre(d.nombre, new Set((await m.find(Calle, { where: { privadaId: this.privadaId }, select: { claveCorta: true } })).map((c) => c.claveCorta)));
    const nueva = { nombre: d.nombre.trim(), nombreNorm: normalizarTexto(d.nombre), claveCorta, coloniaId: d.coloniaId ?? null };
    try {
      const id = (await m.insert(Calle, { ...nueva, empresaId: s.empresaId as string, privadaId: s.privadaActivaId as string, creadoPor: s.usuarioId })).identifiers[0].id as string;
      await this.bitacora.registrar({ entidad: 'calle', entidadId: id, privadaId: s.privadaActivaId, accion: 'crear', despues: { ...vistaBitacora({ id, ...nueva }), ...(nueva.coloniaId ? { coloniaId: nueva.coloniaId } : {}) } });
      return dto({ id, ...nueva }, 0);
    } catch (e) {
      if (esUnicoDuplicado(e)) throw new ErrorApi(409, 'CALLE_DUPLICADA', 'Ya existe una calle con ese nombre.');
      throw e;
    }
  }

  async editar(id: string, d: EditarCalleDto): Promise<CalleDto> {
    const m = this.contexto.manager();
    const s = this.contexto.sesion();
    await candadoDomicilios(m, this.privadaId);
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
      const unidades = await m.find(Unidad, { where: { calleId: id, privadaId: this.privadaId }, order: { id: 'ASC' } });
      const nombres = await nombresDeEdificios(m, unidades);
      for (const u of unidades) {
        const { busqueda } = derivarUnidad(cambios, u.edificioId && nombres.get(u.edificioId), u.interior);
        if (busqueda !== u.busqueda) await m.update(Unidad, { id: u.id }, { busqueda });
      }
    }
    await this.bitacora.registrar({ entidad: 'calle', entidadId: id, privadaId: s.privadaActivaId, accion: 'editar', antes: vistaBitacora(actual), despues: vistaBitacora({ id, ...cambios }) });
    return dto({ id, ...cambios }, unidades);
  }

  /** Baja lógica (spec 004, R-1): el nombre queda libre para otra calle. Sin `incluirVacios`, solo sin casas activas; con él, reglas de la spec 058 (E4). */
  async baja(id: string, incluirVacios?: boolean): Promise<CalleDto> {
    const m = this.contexto.manager();
    await darDeBaja(m, this.bitacora, this.contexto, 'calle', [id], incluirVacios);
    return dto(await m.findOneByOrFail(Calle, { id }), 0);
  }

  /**
   * Spec 009 (R-1 a R-3): mueve todas las unidades activas a otra calle, todo o nada. Orden de bloqueo: las dos calles
   * FOR UPDATE por id, sus edificios FOR UPDATE por id y luego las unidades FOR UPDATE por id; el alta de unidad toma la calle FOR SHARE y espera.
   * Cada casa toma en el destino el edificio del mismo nombre; si no existe, se crea (spec 058).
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
    // Antes que cualquier fila: sin él se cruza con la importación, que escribe las calles en el orden del archivo (40P01).
    await candadoDomicilios(m, this.privadaId);
    await modalidadBloqueada(m, this.privadaId); // la baja del final la toma: nunca después de una casa
    const calles = await m
      .createQueryBuilder(Calle, 'c')
      .setLock('pessimistic_write')
      .where('c.id IN (:...ids) AND c.privadaId = :p AND c.estado = :e', { ids: [origenId, destinoId], p: this.privadaId, e: 'activa' })
      .orderBy('c.id')
      .getMany();
    const origen = calles.find((c) => c.id === origenId);
    const destino = calles.find((c) => c.id === destinoId);
    if (!origen || !destino) throw NO_ENCONTRADO();
    const edificios = await m
      .createQueryBuilder(Edificio, 'e')
      .setLock('pessimistic_write')
      .where('e.calleId IN (:...ids) AND e.privadaId = :p', { ids: [origenId, destinoId], p: this.privadaId })
      .orderBy('e.id')
      .getMany();
    const aMover = await m
      .createQueryBuilder(Unidad, 'u')
      .setLock('pessimistic_write')
      .where('u.calleId = :c AND u.privadaId = :p AND u.estado = :e', { c: origenId, p: this.privadaId, e: 'activa' })
      .orderBy('u.id')
      .getMany();

    // Clave y búsqueda con la misma lógica del alta y la edición de la unidad.
    const porId = new Map(edificios.map((x) => [x.id, x]));
    const nuevas = aMover.map((u) => {
      const edificio = u.edificioId ? (porId.get(u.edificioId) as Edificio) : null;
      return { u, edificio, ...derivarUnidad(destino, edificio?.nombre, u.interior) };
    });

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

    const enDestino = new Map(edificios.filter((x) => x.calleId === destinoId && x.estado === 'activa').map((x) => [x.nombreNorm, x]));
    for (const { edificio: x } of nuevas) {
      if (!x || enDestino.has(x.nombreNorm)) continue;
      const nuevo = await edificioPorNombre(m, this.bitacora, {
        empresaId: destino.empresaId, privadaId: this.privadaId, calleId: destinoId, nombre: x.nombre, usuarioId: s.usuarioId, dentroFraccionamiento: x.dentroFraccionamiento,
      });
      enDestino.set(x.nombreNorm, nuevo);
    }

    const movidas: UnidadTransferidaDto[] = [];
    try {
      for (const n of nuevas) {
        const edificio = n.edificio && (enDestino.get(n.edificio.nombreNorm) as Edificio);
        await m.update(Unidad, { id: n.u.id }, { calleId: destinoId, edificioId: edificio?.id ?? null, edificio: edificio?.nombre ?? null, clave: n.clave, busqueda: n.busqueda, actualizadoEn: new Date(), actualizadoPor: s.usuarioId });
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
    // Los edificios que se vaciaron se van con sus casas: si se quedaran, la calle seguiría pidiendo edificio para una casa suelta (Q-43).
    await marcarBaja(m, this.bitacora, this.contexto, 'edificio', [...new Set(nuevas.flatMap((n) => (n.edificio ? [n.edificio.id] : [])))]);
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
  @ApiOkResponse({ type: [CalleListaDto] })
  listar(@Query() q: ConsultaCallesDto): Promise<CalleListaDto[]> {
    return this.calles.listar(q);
  }

  @Get(':id/edificios')
  @Permiso('ticket.cobrar')
  @ApiOkResponse({ type: EdificiosDeCalleDto })
  edificios(@Param('id', ParseUUIDPipe) id: string): Promise<EdificiosDeCalleDto> {
    return this.calles.edificios(id);
  }

  @Get(':id/unidades')
  @Permiso('ticket.cobrar')
  @ApiOkResponse({ type: [UnidadDeCalleDto] })
  unidades(@Param('id', ParseUUIDPipe) id: string, @Query() q: ConsultaUnidadesDto): Promise<UnidadDeCalleDto[]> {
    return this.calles.unidadesDe(id, q.edificioId);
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

  /**
   * Sin `incluirVacios` en el cuerpo, 409 `CALLE_CON_UNIDADES` (`detalles.unidades`) si tiene unidades activas. Con él (`false` o `true`), los códigos de los demás
   * niveles: `DOMICILIO_CON_RESIDENTES` y, con `false`, `DOMICILIO_CON_VACIOS`. 404 si no existe o ya está en baja.
   */
  @Post(':id/baja')
  @HttpCode(200)
  @Permiso('config.administrar')
  @ApiBody({ type: BajaNivelDto, required: false })
  @ApiOkResponse({ type: CalleDto })
  baja(@Param('id', ParseUUIDPipe) id: string, @Body() d: BajaNivelDto): Promise<CalleDto> {
    return this.calles.baja(id, d.incluirVacios);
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

@Controller('colonias')
export class ColoniasController {
  constructor(private readonly calles: CallesService) {}

  @Get()
  @Permiso('ticket.cobrar')
  @ApiOkResponse({ type: [ColoniaDto] })
  listar(): Promise<ColoniaDto[]> {
    return this.calles.colonias();
  }
}

@Module({ controllers: [CallesController, ColoniasController], providers: [CallesService] })
export class CallesModule {}
