import { Body, Controller, Get, HttpCode, Inject, Injectable, Module, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import { In, IsNull } from 'typeorm';
import type { Config } from '../../comun/config';
import { Permiso } from '../../comun/decoradores';
import { ErrorApi } from '../../comun/error-api';
import { claveCortaLibre, derivarUnidad, normalizarEdificio, normalizarInterior, normalizarTexto } from '../../core/unidad';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { CONFIG } from '../../db/db.module';
import { Calle, Colonia, Edificio, Tag, Titular, Unidad, Vehiculo } from '../../db/entidades';
import { BitacoraService } from '../bitacora/bitacora.service';
import { altasAnuladas, contextoEstado, ultimaAsignacion, vistaTag } from '../titulares/estado-tags';
import { aplicarSuspensionCasa, bloquearSuspensionCasa } from '../titulares/suspension';
import { cubiertoPorCasa } from '../../core/casa';
import type { EstadoAdmin, TipoTitular } from '../../core/tipos';
import { ReanudarDto } from '../titulares/titulares.dto';
import { esUnicoDuplicado } from '../usuarios/usuarios.service';
import { modalidadCobro, vistaCasa } from './casa';
import { edificioPorNombre, nombreDeEdificio } from './edificios';
import { CambiarEstadoUnidadDto, CrearUnidadDto, EditarUnidadDto, UnidadCreadaDto, UnidadFichaDto } from './unidades.dto';

const NO_ENCONTRADO = () => new ErrorApi(404, 'NO_ENCONTRADO', 'No se encontró lo que buscas.');
const INVALIDO = (campo: string, mensaje: string) => new ErrorApi(400, 'VALIDACION', 'Hay datos inválidos en la solicitud.', { campos: [{ campo, codigo: 'invalido', mensaje }] });
const DUPLICADA = (u: Pick<Unidad, 'id' | 'clave'>) => new ErrorApi(409, 'UNIDAD_DUPLICADA', `Ya existe la unidad ${u.clave}.`, { detalles: { existente: { id: u.id, clave: u.clave } } });
/** El choque lo detectó la base: la transacción ya no puede leer cuál es. */
const REPETIDA = () => new ErrorApi(409, 'UNIDAD_DUPLICADA', 'Otra persona acaba de guardar esa unidad. Intenta de nuevo.');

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

  private get quien() {
    const s = this.contexto.sesion();
    return { empresaId: s.empresaId as string, privadaId: this.privadaId, usuarioId: s.usuarioId };
  }

  /**
   * Una calle en baja no recibe unidades (spec 004, R-1).
   * FOR SHARE (spec 009, N3): una baja o transferencia en curso (FOR UPDATE) termina antes; si dio de baja la calle, aquí no se encuentra.
   */
  private async calleActiva(id: string): Promise<Calle> {
    const calle = await this.m.findOne(Calle, { where: { id, privadaId: this.privadaId, estado: 'activa' }, lock: { mode: 'pessimistic_read' } });
    if (!calle) throw NO_ENCONTRADO();
    return calle;
  }

  private async edificioDe(calleId: string, id: string): Promise<Edificio> {
    const edificio = await this.m.findOne(Edificio, { where: { id, calleId, privadaId: this.privadaId, estado: 'activa' }, lock: { mode: 'pessimistic_read' } });
    if (!edificio) throw NO_ENCONTRADO();
    return edificio;
  }

  private edificioPorNombre(calleId: string, nombre: string, dentroFraccionamiento?: boolean | null): Promise<Edificio> {
    return edificioPorNombre(this.m, this.bitacora, { ...this.quien, calleId, nombre, dentroFraccionamiento });
  }

  /** Lo que se guarda de una casa. */
  private datos(calle: Calle, edificio: Edificio | null, interior: string) {
    if (normalizarInterior(interior) === '') throw INVALIDO('interior', 'El depto o casa es obligatorio.');
    return { calleId: calle.id, edificioId: edificio?.id ?? null, edificio: edificio?.nombre ?? null, interior: interior.trim(), ...derivarUnidad(calle, edificio?.nombre, interior) };
  }

  private async sinDuplicado(clave: string, excepto?: string): Promise<void> {
    const otra = await this.m.findOneBy(Unidad, { privadaId: this.privadaId, clave, estado: 'activa' });
    if (otra && otra.id !== excepto) throw DUPLICADA(otra);
  }

  /** Spec 058: la colonia elegida o escrita; una escrita que ya existe se usa y, si no, se crea. Nula si no se mandó. */
  private async coloniaDe(d: CrearUnidadDto): Promise<Colonia | null> {
    const buscar = (donde: object) => this.m.findOne(Colonia, { where: { ...donde, privadaId: this.privadaId, estado: 'activa' }, lock: { mode: 'pessimistic_read' } });
    let colonia: Colonia | null;
    if (d.coloniaId) colonia = await buscar({ id: d.coloniaId });
    else if (d.colonia?.trim()) {
      const { empresaId, privadaId, usuarioId } = this.quien;
      const nombre = d.colonia.trim();
      const nombreNorm = normalizarTexto(nombre);
      colonia = await buscar({ nombreNorm });
      if (!colonia) {
        const [creada]: { id: string }[] = await this.m.query(
          `INSERT INTO colonias (empresa_id, privada_id, nombre, nombre_norm, creado_por) VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (privada_id, nombre_norm) WHERE estado = 'activa' DO NOTHING RETURNING id`,
          [empresaId, privadaId, nombre, nombreNorm, usuarioId],
        );
        if (creada) await this.bitacora.registrar({ entidad: 'colonia', entidadId: creada.id, privadaId, accion: 'crear', despues: { nombre } });
        colonia = await buscar({ nombreNorm });
      }
    } else return null;
    if (!colonia) throw NO_ENCONTRADO();
    return colonia;
  }

  /** Spec 058: la calle elegida (de la colonia que se mandó) o la escrita, que se crea con su clave corta si no existe. */
  private async calleDe(d: CrearUnidadDto, colonia: Colonia | null): Promise<Calle> {
    if (d.calleId) {
      const calle = await this.calleActiva(d.calleId);
      if (colonia && calle.coloniaId !== colonia.id) throw NO_ENCONTRADO();
      return calle;
    }
    if (!d.calle?.trim()) throw INVALIDO('calleId', 'La calle es obligatoria.');
    const { empresaId, privadaId, usuarioId } = this.quien;
    const nombre = d.calle.trim();
    const nombreNorm = normalizarTexto(nombre);
    const coloniaId = colonia?.id ?? null;
    const buscar = () => this.m.findOne(Calle, { where: { privadaId, nombreNorm, coloniaId: coloniaId ?? IsNull(), estado: 'activa' }, lock: { mode: 'pessimistic_read' } });
    let calle = await buscar();
    if (!calle) {
      // Si la privada usa colonias, una calle nueva sin colonia podría repetir la de alguna: se pide, no se adivina.
      if (!colonia && (await this.m.existsBy(Colonia, { privadaId, estado: 'activa' }))) throw INVALIDO('coloniaId', 'Elige la colonia de la calle.');
      // También las de baja: sus casas conservan la clave que se armó con ella.
      const usadas = new Set((await this.m.find(Calle, { where: { privadaId }, select: { claveCorta: true } })).map((c) => c.claveCorta));
      const claveCorta = claveCortaLibre(nombre, usadas);
      const [creada]: { id: string }[] = await this.m.query(
        `INSERT INTO calles (empresa_id, privada_id, colonia_id, nombre, nombre_norm, clave_corta, creado_por) VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (privada_id, colonia_id, nombre_norm) WHERE estado = 'activa' DO NOTHING RETURNING id`,
        [empresaId, privadaId, coloniaId, nombre, nombreNorm, claveCorta, usuarioId],
      );
      if (creada) await this.bitacora.registrar({ entidad: 'calle', entidadId: creada.id, privadaId, accion: 'crear', despues: { id: creada.id, nombre, claveCorta, coloniaId } });
      calle = await buscar();
    }
    if (!calle) throw NO_ENCONTRADO();
    return calle;
  }

  /** Spec 058: como hoy (Q-43) el edificio es obligatorio, salvo en una calle nueva o que no tiene edificios. */
  private async edificioDelAlta(d: CrearUnidadDto, calle: Calle): Promise<Edificio | null> {
    if (d.edificioId) return this.edificioDe(calle.id, d.edificioId);
    if (normalizarEdificio(d.edificio ?? '') !== '') return this.edificioPorNombre(calle.id, d.edificio as string);
    if (await this.m.existsBy(Edificio, { calleId: calle.id, privadaId: this.privadaId, estado: 'activa' })) throw INVALIDO('edificio', 'El edificio es obligatorio.');
    return null;
  }

  /**
   * El alta desde la caja (spec 058): agrega el nivel que falte, o nada. En cada nivel llega el id de la lista o un nombre.
   * El candado consultivo va antes que cualquier fila: dos cajas que agregan lo mismo entran una después de la otra, y dos calles nuevas no toman la
   * misma clave corta. Contra quien no lo toma (la importación, la pantalla Calles) deciden los ON CONFLICT.
   */
  async crear(d: CrearUnidadDto): Promise<UnidadCreadaDto> {
    for (const [id, nombre] of [['coloniaId', 'colonia'], ['calleId', 'calle'], ['edificioId', 'edificio']] as const) {
      if (d[id] && d[nombre]?.trim()) throw INVALIDO(id, 'Elige uno de la lista o escribe uno nuevo, no los dos.');
    }
    await this.m.query("SELECT pg_advisory_xact_lock(hashtext('domicilios:' || $1::text))", [this.privadaId]);
    const calle = await this.calleDe(d, await this.coloniaDe(d));
    const datos = this.datos(calle, await this.edificioDelAlta(d, calle), d.interior);
    await this.sinDuplicado(datos.clave);
    const { empresaId, privadaId, usuarioId } = this.quien;
    // Una casa en baja con esa clave se reactiva: conserva su id y su historia. FOR UPDATE vuelve a revisar el estado tras esperar.
    const enBaja = await this.m.createQueryBuilder(Unidad, 'u').setLock('pessimistic_write')
      .where("u.privadaId = :p AND u.clave = :clave AND u.estado = 'baja'", { p: privadaId, clave: datos.clave }).orderBy('u.actualizadoEn', 'DESC').addOrderBy('u.id').limit(1).getOne();
    if (enBaja) {
      try {
        await this.m.update(Unidad, { id: enBaja.id }, { ...datos, estado: 'activa', actualizadoEn: new Date(), actualizadoPor: usuarioId });
      } catch (e) {
        if (esUnicoDuplicado(e)) throw REPETIDA();
        throw e;
      }
      await this.bitacora.registrar({ entidad: 'unidad', entidadId: enBaja.id, privadaId, accion: 'reactivar', antes: { estado: 'baja' }, despues: { clave: datos.clave, estado: 'activa' } });
      return { id: enBaja.id, clave: datos.clave };
    }
    const [creada] = (await this.m.createQueryBuilder().insert().into(Unidad).values({ ...datos, empresaId, privadaId, creadoPor: usuarioId }).orIgnore().returning('id').execute()).raw as { id: string }[];
    if (!creada) {
      await this.sinDuplicado(datos.clave);
      throw REPETIDA();
    }
    await this.bitacora.registrar({ entidad: 'unidad', entidadId: creada.id, privadaId, accion: 'crear', despues: { clave: datos.clave } });
    return { id: creada.id, clave: datos.clave };
  }

  async editar(id: string, d: EditarUnidadDto): Promise<UnidadCreadaDto> {
    if (d.edificioId && d.edificio?.trim()) throw INVALIDO('edificioId', 'Elige uno de la lista o escribe uno nuevo, no los dos.');
    const actual = await this.m.findOneBy(Unidad, { id, privadaId: this.privadaId });
    if (!actual) throw NO_ENCONTRADO();
    // Como en el alta (Q-43): si se manda el edificio, no puede ir vacío. Las unidades importadas sin edificio siguen editables sin tocarlo.
    if (!d.edificioId && typeof d.edificio === 'string' && normalizarEdificio(d.edificio) === '') throw INVALIDO('edificio', 'El edificio es obligatorio.');
    const calle = await this.calleActiva(d.calleId ?? actual.calleId);
    let edificio = actual.edificioId ? await this.m.findOneByOrFail(Edificio, { id: actual.edificioId }) : null;
    if (d.edificioId) edificio = await this.edificioDe(calle.id, d.edificioId);
    else if (typeof d.edificio === 'string') edificio = await this.edificioPorNombre(calle.id, d.edificio);
    // Solo cambia de calle: el edificio del mismo nombre en la otra.
    else if (edificio && edificio.calleId !== calle.id) edificio = await this.edificioPorNombre(calle.id, edificio.nombre, edificio.dentroFraccionamiento);
    const datos = this.datos(calle, edificio, d.interior ?? actual.interior);
    await this.sinDuplicado(datos.clave, id);
    try {
      await this.m.update(Unidad, { id }, { ...datos, actualizadoEn: new Date(), actualizadoPor: this.contexto.sesion().usuarioId });
    } catch (e) {
      if (esUnicoDuplicado(e)) throw REPETIDA();
      throw e;
    }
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
      edificio: await nombreDeEdificio(this.m, u),
      interior: u.interior,
      titulares: titulares.map((t) => ({ id: t.id, nombre: t.nombre, tipo: t.tipo, estado: t.estado, tags: tags.filter((x) => x.titularId === t.id).map((x) => vistaTag(x, t, ce, vehiculos, todos, cubre(t, x), anulados)) })),
      ...(porCasa ? { casa: vistaCasa(u, ce) } : {}),
    };
  }
}

@Controller('unidades')
export class UnidadesController {
  constructor(private readonly unidades: UnidadesService) {}

  /**
   * Agrega una casa y el nivel que le falte: en cada nivel va el id de la lista o un nombre nuevo (400 si van los dos). Un nombre que ya existe usa el
   * existente. 404 si un nivel no es hijo del anterior, está en baja o es de otra privada; 409 `UNIDAD_DUPLICADA` con `detalles.existente` si la casa ya está.
   */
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
