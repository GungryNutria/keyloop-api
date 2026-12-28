import { Inject, Injectable } from '@nestjs/common';
import { IsNull, MoreThan, QueryFailedError } from 'typeorm';
import type { Config } from '../../comun/config';
import { ErrorApi } from '../../comun/error-api';
import { hoyEnZona } from '../../comun/hoy';
import { esFecha } from '../../core/meses';
import { cicloDeLaPrivada, nombreDeCiclo } from '../../core/precios';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { CONFIG } from '../../db/db.module';
import { CicloEscolar, Descuento, Privada, Ticket, Tarifa } from '../../db/entidades';
import { BitacoraService } from '../bitacora/bitacora.service';
import { bloquearPrivada, instanteDeLaBase } from '../unidades/casa';
import type { CicloActualDto, CicloDto, CrearCicloDto, CrearDescuentoDto, CrearTarifaDto, DescuentoDto, EditarCicloDto, EditarDescuentoDto, GuardarCicloDto, TarifaDto, TipoDescuento, AplicaA } from './catalogos.dto';

const NO_ENCONTRADO = () => new ErrorApi(404, 'NO_ENCONTRADO', 'No se encontró lo que buscas.');
const invalido = (campo: string, mensaje: string) =>
  new ErrorApi(400, 'VALIDACION', 'Hay datos inválidos en la solicitud.', { campos: [{ campo, codigo: 'invalido', mensaje }] });

const tarifaDto = (t: Tarifa): TarifaDto => ({
  id: t.id,
  vigenteDesde: t.vigenteDesde,
  mensualResidente: t.mensualResidente,
  mensualProveedor: t.mensualProveedor,
  mensualPersonalEspecial: t.mensualPersonalEspecial,
  cicloEscolar: t.cicloEscolar,
  nuevoTag: t.nuevoTag,
  reposicion: t.reposicion,
  portaTag: t.portaTag,
  anualidadMesesCobrados: 12,
  ivaBp: t.ivaBp,
  mensualUnidad: t.mensualUnidad,
});
const PRECIOS = ['mensualResidente', 'mensualProveedor', 'mensualPersonalEspecial', 'cicloEscolar', 'nuevoTag', 'reposicion', 'portaTag', 'ivaBp', 'mensualUnidad'] as const;
const soloPrecios = (t: TarifaDto) => Object.fromEntries([['vigenteDesde', t.vigenteDesde], ...PRECIOS.map((k) => [k, t[k]])]);

/** Precios por versión (REQ-57, REQ-94): cada cambio inserta una versión; los tickets ya emitidos no se tocan. */
@Injectable()
export class TarifasService {
  constructor(
    private readonly contexto: ContextoSolicitud,
    private readonly bitacora: BitacoraService,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  private async hoy(): Promise<string> {
    const p = await this.contexto.manager().findOneByOrFail(Privada, { id: this.contexto.privadaActiva() });
    return hoyEnZona(p.zonaHoraria, this.config.keyloopHoy);
  }

  /** La última versión con `vigente_desde <= hoy`. */
  async vigente(): Promise<TarifaDto> {
    const t = await this.contexto
      .manager()
      .createQueryBuilder(Tarifa, 't')
      .where('t.privadaId = :p AND t.vigenteDesde <= :hoy', { p: this.contexto.privadaActiva(), hoy: await this.hoy() })
      .orderBy('t.vigenteDesde', 'DESC')
      .getOne();
    if (!t) throw NO_ENCONTRADO();
    return tarifaDto(t);
  }

  async listar(): Promise<TarifaDto[]> {
    const filas = await this.contexto.manager().find(Tarifa, { where: { privadaId: this.contexto.sesion().privadaActivaId as string }, order: { vigenteDesde: 'DESC' } });
    return filas.map(tarifaDto);
  }

  async crear(dto: CrearTarifaDto): Promise<TarifaDto> {
    const m = this.contexto.manager();
    const s = this.contexto.sesion();
    const vigenteDesde = dto.vigenteDesde ?? (await this.hoy());
    if (!esFecha(vigenteDesde)) throw invalido('vigenteDesde', 'La fecha no es válida.');
    const anterior = await this.vigente().catch(() => null);
    // Spec 008 (R-3, H-5): la web desplegada no manda la cuota por casa; sin ella se conserva la de la tarifa vigente. Spec 024:
    // `anualidadMesesCobrados` ya no es un precio (no está en PRECIOS): si llega, se ignora.
    const valores = Object.fromEntries(PRECIOS.map((k) => [k, k === 'mensualUnidad' ? dto.mensualUnidad ?? anterior?.mensualUnidad ?? 0 : dto[k]])) as Partial<Tarifa>;

    // Una versión con esa fecha que ningún ticket usó se corrige en su lugar; si ya se usó, no se toca (REQ-94).
    const misma = await m.findOneBy(Tarifa, { privadaId: s.privadaActivaId as string, vigenteDesde });
    let id: string;
    if (misma) {
      // Spec 042: una entrega en $0 no usó ningún precio: no impide corregir los del día.
      if (await m.existsBy(Ticket, { tarifaId: misma.id, totalCentavos: MoreThan(0) })) {
        throw new ErrorApi(409, 'TARIFA_EN_USO', 'Ya hay tickets con la versión de esa fecha; elige una fecha posterior.');
      }
      await m.update(Tarifa, { id: misma.id }, { ...valores, actualizadoEn: new Date(), actualizadoPor: s.usuarioId });
      id = misma.id;
    } else {
      id = (await m.insert(Tarifa, { ...valores, vigenteDesde, empresaId: s.empresaId as string, privadaId: s.privadaActivaId as string, creadoPor: s.usuarioId })).identifiers[0].id;
    }
    const nueva = tarifaDto(await m.findOneByOrFail(Tarifa, { id }));
    await this.bitacora.registrar({ entidad: 'tarifa', entidadId: id, privadaId: s.privadaActivaId, accion: 'cambiar', antes: anterior && soloPrecios(anterior), despues: soloPrecios(nueva) });
    return nueva;
  }
}

const cicloDto = (c: CicloEscolar): CicloDto => ({ id: c.id, nombre: c.nombre, inicio: c.inicio, fin: c.fin });

/** Ciclos escolares (REQ-95): solo sugieren "Vigente hasta"; no se traslapan. */
@Injectable()
export class CiclosService {
  constructor(
    private readonly contexto: ContextoSolicitud,
    private readonly bitacora: BitacoraService,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  /** Los no retirados (spec 028). */
  private vigentes(): Promise<CicloEscolar[]> {
    return this.contexto.manager().find(CicloEscolar, { where: { privadaId: this.contexto.sesion().privadaActivaId as string, retiradoEn: IsNull() }, order: { inicio: 'ASC' } });
  }

  async listar(): Promise<CicloDto[]> {
    return (await this.vigentes()).map(cicloDto);
  }

  private async elActual(vigentes: CicloEscolar[]): Promise<CicloEscolar | null> {
    const p = await this.contexto.manager().findOneByOrFail(Privada, { id: this.contexto.sesion().privadaActivaId as string });
    return cicloDeLaPrivada(vigentes, hoyEnZona(p.zonaHoraria, this.config.keyloopHoy));
  }

  async actual(): Promise<CicloActualDto> {
    const c = await this.elActual(await this.vigentes());
    return { ciclo: c && cicloDto(c) };
  }

  /**
   * Spec 028 (S9 a S11): deja un solo ciclo vigente, con estas fechas. No cambia la fila anterior: la retira, junto con cualquier otra,
   * e inserta la nueva. Así un ciclo que ya no se muestra no causa `CICLO_TRASLAPADO` ni le gana al recién guardado, y los tickets se
   * reimprimen con el ciclo de cuando se emitieron. Repetir las mismas fechas no escribe nada si ya es el único.
   */
  async guardarActual(dto: GuardarCicloDto): Promise<CicloActualDto> {
    this.validarFechas(dto.inicio, dto.fin);
    if (dto.fin === dto.inicio) throw invalido('fin', 'El fin debe ser posterior al inicio.');
    const m = this.contexto.manager();
    const s = this.contexto.sesion();
    const privadaId = s.privadaActivaId as string;
    // Dos guardados a la vez se forman aquí.
    await bloquearPrivada(m, privadaId);
    const vigentes = await this.vigentes();
    const actual = await this.elActual(vigentes);
    const mismas = actual?.inicio === dto.inicio && actual.fin === dto.fin;
    if (mismas && vigentes.length === 1) return { ciclo: cicloDto(actual) };

    const ahora = await instanteDeLaBase(m);
    if (vigentes.length > 0) await m.update(CicloEscolar, { privadaId, retiradoEn: IsNull() }, { retiradoEn: ahora, actualizadoEn: ahora, actualizadoPor: s.usuarioId });
    const id = await this.guardar(() =>
      m.insert(CicloEscolar, { nombre: mismas ? actual.nombre : nombreDeCiclo(dto.inicio, dto.fin), inicio: dto.inicio, fin: dto.fin, creadoEn: ahora, empresaId: s.empresaId as string, privadaId, creadoPor: s.usuarioId })
        .then((r) => r.identifiers[0].id as string),
    );
    const nuevo = cicloDto(await m.findOneByOrFail(CicloEscolar, { id }));
    await this.bitacora.registrar({
      entidad: 'ciclo', entidadId: id, privadaId, accion: actual ? 'editar' : 'crear',
      ...(actual ? { antes: cicloDto(actual) } : {}), despues: { ...nuevo, retirados: vigentes.map((c) => c.id) },
    });
    return { ciclo: nuevo };
  }

  async crear(dto: CrearCicloDto): Promise<CicloDto> {
    const s = this.contexto.sesion();
    this.validarFechas(dto.inicio, dto.fin);
    const c = await this.guardar(() =>
      this.contexto.manager().insert(CicloEscolar, { ...dto, empresaId: s.empresaId as string, privadaId: s.privadaActivaId as string, creadoPor: s.usuarioId }).then((r) => r.identifiers[0].id as string),
    );
    const nuevo = cicloDto(await this.contexto.manager().findOneByOrFail(CicloEscolar, { id: c }));
    await this.bitacora.registrar({ entidad: 'ciclo', entidadId: nuevo.id, privadaId: s.privadaActivaId, accion: 'crear', despues: nuevo });
    return nuevo;
  }

  async editar(id: string, dto: EditarCicloDto): Promise<CicloDto> {
    const m = this.contexto.manager();
    const s = this.contexto.sesion();
    // Spec 028: si se cruza con `guardarActual`, espera y ya lo encuentra retirado (404): un retirado no cambia, por los tickets.
    await bloquearPrivada(m, s.privadaActivaId as string);
    const actual = await m.findOneBy(CicloEscolar, { id, privadaId: s.privadaActivaId as string, retiradoEn: IsNull() });
    if (!actual) throw NO_ENCONTRADO();
    const nuevo = { nombre: dto.nombre ?? actual.nombre, inicio: dto.inicio ?? actual.inicio, fin: dto.fin ?? actual.fin };
    this.validarFechas(nuevo.inicio, nuevo.fin);
    await this.guardar(async () => (await m.update(CicloEscolar, { id }, { ...nuevo, actualizadoEn: new Date(), actualizadoPor: s.usuarioId }), id));
    await this.bitacora.registrar({ entidad: 'ciclo', entidadId: id, privadaId: s.privadaActivaId, accion: 'editar', antes: cicloDto(actual), despues: { id, ...nuevo } });
    return { id, ...nuevo };
  }

  private validarFechas(inicio: string, fin: string): void {
    if (!esFecha(inicio)) throw invalido('inicio', 'La fecha no es válida.');
    if (!esFecha(fin)) throw invalido('fin', 'La fecha no es válida.');
    if (fin < inicio) throw invalido('fin', 'El fin no puede ser anterior al inicio.');
  }

  /** El traslape lo impide la base (EXCLUDE); aquí se traduce. La petición falla completa y la transacción se revierte. */
  private async guardar(accion: () => Promise<string>): Promise<string> {
    try {
      return await accion();
    } catch (e) {
      if (e instanceof QueryFailedError && (e.driverError as { code?: string }).code === '23P01') {
        throw new ErrorApi(409, 'CICLO_TRASLAPADO', 'El ciclo se traslapa con otro de la privada.', { detalles: { detalle: (e.driverError as { detail?: string }).detail } });
      }
      throw e;
    }
  }
}

const descuentoDto = (d: Descuento): DescuentoDto => ({ id: d.id, nombre: d.nombre, tipo: d.tipo as TipoDescuento, valor: d.valor, aplicaA: d.aplicaA as AplicaA, activo: d.activo });

/** Catálogo de descuentos (REQ-88). El cajero solo ve los activos. */
@Injectable()
export class DescuentosService {
  constructor(
    private readonly contexto: ContextoSolicitud,
    private readonly bitacora: BitacoraService,
  ) {}

  async listar(): Promise<DescuentoDto[]> {
    const s = this.contexto.sesion();
    const filas = await this.contexto.manager().find(Descuento, {
      where: { privadaId: s.privadaActivaId as string, ...(s.rol === 'administrador' ? {} : { activo: true }) },
      order: { nombre: 'ASC' },
    });
    return filas.map(descuentoDto);
  }

  async crear(dto: CrearDescuentoDto): Promise<DescuentoDto> {
    const s = this.contexto.sesion();
    this.validarValor(dto.tipo, dto.valor);
    const id = (await this.contexto.manager().insert(Descuento, { ...dto, activo: dto.activo ?? true, empresaId: s.empresaId as string, privadaId: s.privadaActivaId as string, creadoPor: s.usuarioId })).identifiers[0].id as string;
    const nuevo = descuentoDto(await this.contexto.manager().findOneByOrFail(Descuento, { id }));
    await this.bitacora.registrar({ entidad: 'descuento', entidadId: id, privadaId: s.privadaActivaId, accion: 'crear', despues: nuevo });
    return nuevo;
  }

  async editar(id: string, dto: EditarDescuentoDto): Promise<DescuentoDto> {
    const m = this.contexto.manager();
    const s = this.contexto.sesion();
    const actual = await m.findOneBy(Descuento, { id, privadaId: s.privadaActivaId as string });
    if (!actual) throw NO_ENCONTRADO();
    this.validarValor(dto.tipo ?? (actual.tipo as TipoDescuento), dto.valor ?? actual.valor);
    await m.update(Descuento, { id }, { ...dto, actualizadoEn: new Date(), actualizadoPor: s.usuarioId });
    const nuevo = descuentoDto(await m.findOneByOrFail(Descuento, { id }));
    await this.bitacora.registrar({ entidad: 'descuento', entidadId: id, privadaId: s.privadaActivaId, accion: dto.activo === false ? 'desactivar' : 'editar', antes: descuentoDto(actual), despues: nuevo });
    return nuevo;
  }

  private validarValor(tipo: TipoDescuento, valor: number): void {
    if (tipo === 'porcentaje' && valor > 10000) throw invalido('valor', 'Un porcentaje va de 0 a 10000 puntos base.');
  }
}
