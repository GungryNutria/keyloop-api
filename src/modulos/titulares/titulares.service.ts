import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { In, IsNull } from 'typeorm';
import type { Config } from '../../comun/config';
import { ErrorApi } from '../../comun/error-api';
import { puede } from '../../core/matriz';
import { normalizarTexto } from '../../core/unidad';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { CONFIG } from '../../db/db.module';
import { Bitacora, DatosFiscales, Marbete, Tag, Ticket, Titular, Unidad, Vehiculo } from '../../db/entidades';
import { BitacoraService } from '../bitacora/bitacora.service';
import { TarifasService } from '../catalogos/catalogos.service';
import { contextoEstado, vistaTag } from './estado-tags';
import type {
  BajaDto, CambiarEstadoTagDto, CrearTagDto, CrearTitularDto, CrearVehiculoDto, EditarTagDto, EditarTitularDto, EditarVehiculoDto,
  HistorialTagDto, TagNuevoDto, TagVistaDto, TitularFichaDto, TipoTitularDto, VehiculoNuevoDto,
} from './titulares.dto';

type Campo = { campo: string; codigo: string; mensaje: string };

const NO_ENCONTRADO = () => new ErrorApi(404, 'NO_ENCONTRADO', 'No se encontró lo que buscas.');
const NUMERO_TAG = /^\d{8}$/;
const CORREO = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const TENENCIAS = ['propietario', 'inquilino'];
const NIVELES = ['kinder', 'primaria', 'secundaria'];
const PUESTOS = ['padre de familia', 'docente'];
const CON_VEHICULO: TipoTitularDto[] = ['residente', 'proveedor', 'escolar'];

const soloDigitos = (x: string): string => x.replace(/\D/g, '');
const placasNorm = (p: string): string => p.toLowerCase().replace(/[^a-z0-9]/g, '');
const lleno = (x: string | undefined | null): x is string => typeof x === 'string' && x.trim() !== '';

/** Titulares, vehículos y TAGs (REQ-26 a REQ-33, REQ-52 a REQ-55, REQ-109). El cobro y el alta cobrable son de T-8. */
@Injectable()
export class TitularesService {
  constructor(
    private readonly contexto: ContextoSolicitud,
    private readonly bitacora: BitacoraService,
    private readonly tarifas: TarifasService,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  private get m() {
    return this.contexto.manager();
  }
  private get privadaId(): string {
    return this.contexto.sesion().privadaActivaId as string;
  }

  // --- validación ---

  private validar(d: CrearTitularDto | EditarTitularDto, tipo: TipoTitularDto, alta: boolean): Campo[] {
    const errores: Campo[] = [];
    const mal = (campo: string, mensaje: string) => errores.push({ campo, codigo: 'invalido', mensaje });
    const obligatorio = (campo: string, valor: unknown, mensaje: string) => {
      if (alta || valor !== undefined) if (!lleno(valor as string)) mal(campo, mensaje);
    };
    obligatorio('nombre', d.nombre, 'El nombre es obligatorio.');
    // El celular es obligatorio en residente, proveedor y escolar; en visita programada y personal especial es opcional, pero si viene lleva 10 dígitos.
    const exigeCelular = ['residente', 'proveedor', 'escolar'].includes(tipo);
    if (lleno(d.celular) ? soloDigitos(d.celular).length !== 10 : exigeCelular && (alta || d.celular !== undefined)) mal('celular', 'El celular debe tener exactamente 10 dígitos.');
    if (lleno(d.correo) && !CORREO.test(d.correo)) mal('correo', 'El correo no tiene un formato válido.');
    if (tipo === 'residente') {
      obligatorio('tenencia', d.tenencia, 'La tenencia es obligatoria.');
      if (lleno(d.tenencia) && !TENENCIAS.includes(d.tenencia)) mal('tenencia', 'La tenencia es propietario o inquilino.');
    }
    if (tipo === 'proveedor') obligatorio('razonSocial', d.razonSocial, 'La razón social es obligatoria.');
    if (tipo === 'escolar') {
      obligatorio('alumno', d.alumno, 'El alumno es obligatorio.');
      obligatorio('nivel', d.nivel, 'El nivel es obligatorio.');
      if (lleno(d.nivel) && !NIVELES.includes(d.nivel)) mal('nivel', 'El nivel es kinder, primaria o secundaria.');
      if (lleno(d.puesto) && !PUESTOS.includes(d.puesto)) mal('puesto', 'El puesto es padre de familia o docente.');
    }
    return errores;
  }

  private validarVehiculos(vs: VehiculoNuevoDto[], prefijo = 'vehiculos'): Campo[] {
    return vs.flatMap((v, i) => [
      ...(lleno(v.marcaModelo) ? [] : [{ campo: `${prefijo}.${i}.marcaModelo`, codigo: 'invalido', mensaje: 'La marca o modelo es obligatoria.' }]),
      ...(lleno(v.placas) ? [] : [{ campo: `${prefijo}.${i}.placas`, codigo: 'invalido', mensaje: 'Las placas son obligatorias.' }]),
    ]);
  }

  private validarTags(tags: TagNuevoDto[], vehiculos: number, prefijo = 'tags'): Campo[] {
    const vistos = new Set<string>();
    return tags.flatMap((t, i) => {
      const errores: Campo[] = [];
      if (!NUMERO_TAG.test(t.numero ?? '')) errores.push({ campo: `${prefijo}.${i}.numero`, codigo: 'invalido', mensaje: 'El TAG debe tener exactamente 8 dígitos.' });
      else if (vistos.has(t.numero)) errores.push({ campo: `${prefijo}.${i}.numero`, codigo: 'duplicado', mensaje: 'El número está repetido en la solicitud.' });
      vistos.add(t.numero);
      if (t.vehiculoIndice !== undefined && !(Number.isInteger(t.vehiculoIndice) && t.vehiculoIndice >= 0 && t.vehiculoIndice < vehiculos)) {
        errores.push({ campo: `${prefijo}.${i}.vehiculoIndice`, codigo: 'invalido', mensaje: 'El vehículo no existe en la solicitud.' });
      }
      return errores;
    });
  }

  private lanzar(campos: Campo[]): void {
    if (campos.length > 0) throw new ErrorApi(400, 'VALIDACION', 'Hay datos inválidos en la solicitud.', { campos });
  }

  private async unidadDePrivada(id: string): Promise<Unidad> {
    const u = await this.m.findOneBy(Unidad, { id, privadaId: this.privadaId });
    if (!u) throw NO_ENCONTRADO();
    return u;
  }

  /** Reglas de alta de un TAG sin cobro (REQ-54, REQ-109): decide si queda sin cobro o en SIN PAGO, o si requiere cobro. */
  private async reglaAlta(tipo: TipoTitularDto): Promise<{ sinCobro: boolean; cobrable: boolean }> {
    const rol = this.contexto.sesion().rol;
    if (tipo === 'visita_programada') return { sinCobro: true, cobrable: false };
    if (tipo !== 'personal_especial') return { sinCobro: false, cobrable: true };
    const precio = (await this.tarifas.vigente()).mensualPersonalEspecial;
    if (precio === 0) {
      if (!puede('titular.altaSinCobro', rol)) this.sinPermiso();
      return { sinCobro: true, cobrable: false };
    }
    return { sinCobro: false, cobrable: true };
  }

  private sinPermiso(): never {
    throw new ErrorApi(403, 'SIN_PERMISO', 'No tienes permiso para esta acción.', { detalles: { accion: 'titular.altaSinCobro', rolRequerido: ['supervisor', 'administrador'] } });
  }

  /** Un TAG cobrable se da de alta con su primer cobro, salvo el personal especial con precio, que solo da de alta S y A (SIN PAGO). */
  private exigirAltaSinCobro(tipo: TipoTitularDto, regla: { cobrable: boolean }): void {
    if (!regla.cobrable) return;
    const rol = this.contexto.sesion().rol;
    if (tipo === 'personal_especial' && puede('titular.altaSinCobro', rol)) return;
    throw new ErrorApi(422, 'ALTA_REQUIERE_COBRO', 'Un TAG que se cobra se da de alta junto con su primer cobro (ticket).');
  }

  async verificarNumeros(numeros: string[]): Promise<void> {
    if (numeros.length === 0) return;
    const existente = await this.m.findOne(Tag, { where: { privadaId: this.privadaId, numero: In(numeros) } });
    if (existente) {
      const t = await this.m.findOneBy(Titular, { id: existente.titularId });
      throw new ErrorApi(409, 'TAG_DUPLICADO', `El TAG ${existente.numero} ya existe y es de ${t?.nombre ?? 'otro titular'}.`, {
        detalles: { numero: existente.numero, titularId: existente.titularId, titular: t?.nombre ?? null },
      });
    }
  }

  // --- altas ---

  async crear(d: CrearTitularDto): Promise<TitularFichaDto> {
    return this.ficha((await this.crearInterno(d, false)).id);
  }

  /** Alta de un titular (con vehículos y TAGs). Con `permitirCobrables`, la usa el ticket (REQ-54) y devuelve los TAGs en orden. */
  async crearInterno(d: CrearTitularDto, permitirCobrables: boolean): Promise<{ id: string; tagIds: string[] }> {
    const s = this.contexto.sesion();
    const vehiculos = d.vehiculos ?? [];
    const tags = d.tags ?? [];
    const campos = [...this.validar(d, d.tipo, true), ...this.validarVehiculos(vehiculos), ...this.validarTags(tags, vehiculos.length)];
    if (d.tipo === 'residente' && !d.unidadId) campos.push({ campo: 'unidadId', codigo: 'invalido', mensaje: 'Un residente necesita su unidad.' });
    if (CON_VEHICULO.includes(d.tipo) && vehiculos.length === 0) campos.push({ campo: 'vehiculos', codigo: 'invalido', mensaje: 'Agrega al menos un vehículo.' });
    this.lanzar(campos);

    const regla = await this.reglaAlta(d.tipo);
    if (tags.length > 0 && !permitirCobrables) this.exigirAltaSinCobro(d.tipo, regla);
    const unidad = d.unidadId ? await this.unidadDePrivada(d.unidadId) : null;
    await this.verificarNumeros(tags.map((t) => t.numero));

    const base = { empresaId: s.empresaId as string, privadaId: this.privadaId, creadoPor: s.usuarioId };
    const id = randomUUID();
    await this.m.insert(Titular, {
      ...base, id, tipo: d.tipo, nombre: d.nombre.trim(), busqueda: normalizarTexto(`${d.nombre} ${d.razonSocial ?? ''} ${d.alumno ?? ''} ${soloDigitos(d.celular ?? '')}`),
      celular: lleno(d.celular) ? soloDigitos(d.celular) : null, correo: lleno(d.correo) ? d.correo : null, unidadId: unidad?.id ?? null,
      tenencia: d.tipo === 'residente' ? (d.tenencia as string) : null, razonSocial: d.razonSocial ?? null, conFactura: d.conFactura ?? false,
      escuela: d.escuela ?? null, puesto: d.puesto ?? null, alumno: d.alumno ?? null, nivel: d.nivel ?? null,
      dependenciaMotivo: d.dependenciaMotivo ?? null, comentarios: d.comentarios ?? null,
    });
    const vehiculoIds = vehiculos.map(() => randomUUID());
    if (vehiculos.length > 0) {
      await this.m.insert(Vehiculo, vehiculos.map((v, i) => ({ ...base, id: vehiculoIds[i], titularId: id, marcaModelo: (v.marcaModelo as string).trim(), placas: (v.placas as string).trim(), placasNorm: placasNorm(v.placas as string) })));
    }
    await this.bitacora.registrar({ entidad: 'titular', entidadId: id, privadaId: this.privadaId, accion: 'crear', despues: { tipo: d.tipo, nombre: d.nombre.trim(), dependenciaMotivo: d.dependenciaMotivo ?? null } });
    const tagIds: string[] = [];
    for (const t of tags) {
      tagIds.push(await this.insertarTag(id, unidad?.id ?? null, t.numero, t.vehiculoIndice === undefined ? null : vehiculoIds[t.vehiculoIndice], regla.sinCobro));
    }
    return { id, tagIds };
  }

  /** TAGs (y vehículos) nuevos de un titular que ya existe, dentro del ticket (REQ-54). Devuelve los ids de los TAGs en orden. */
  async agregarTagsInterno(titularId: string, vehiculos: VehiculoNuevoDto[], tags: TagNuevoDto[]): Promise<string[]> {
    const titular = await this.titular(titularId);
    this.lanzar([...this.validarVehiculos(vehiculos), ...this.validarTags(tags, vehiculos.length)]);
    const regla = await this.reglaAlta(titular.tipo as TipoTitularDto);
    await this.verificarNumeros(tags.map((x) => x.numero));
    const s = this.contexto.sesion();
    const base = { empresaId: s.empresaId as string, privadaId: this.privadaId, creadoPor: s.usuarioId };
    const vehiculoIds = vehiculos.map(() => randomUUID());
    if (vehiculos.length > 0) {
      await this.m.insert(Vehiculo, vehiculos.map((v, i) => ({ ...base, id: vehiculoIds[i], titularId, marcaModelo: (v.marcaModelo as string).trim(), placas: (v.placas as string).trim(), placasNorm: placasNorm(v.placas as string) })));
    }
    const ids: string[] = [];
    for (const x of tags) ids.push(await this.insertarTag(titularId, titular.unidadId, x.numero, x.vehiculoIndice === undefined ? null : vehiculoIds[x.vehiculoIndice], regla.sinCobro));
    return ids;
  }

  /** Validaciones del alta sin escribir nada (vista previa del cobro). */
  async validarAltaSinEscribir(titular: CrearTitularDto | null, vehiculos: VehiculoNuevoDto[], tags: TagNuevoDto[]): Promise<void> {
    const campos = [...(titular ? this.validar(titular, titular.tipo, true) : []), ...this.validarVehiculos(vehiculos), ...this.validarTags(tags, vehiculos.length)];
    if (titular?.tipo === 'residente' && !titular.unidadId) campos.push({ campo: 'unidadId', codigo: 'invalido', mensaje: 'Un residente necesita su unidad.' });
    if (titular && CON_VEHICULO.includes(titular.tipo) && vehiculos.length === 0) campos.push({ campo: 'vehiculos', codigo: 'invalido', mensaje: 'Agrega al menos un vehículo.' });
    this.lanzar(campos);
    await this.verificarNumeros(tags.map((x) => x.numero));
  }

  private async insertarTag(titularId: string, unidadId: string | null, numero: string, vehiculoId: string | null, sinCobro: boolean): Promise<string> {
    const s = this.contexto.sesion();
    const id = randomUUID();
    await this.m.insert(Tag, { id, empresaId: s.empresaId as string, privadaId: this.privadaId, numero, titularId, unidadId, vehiculoId, sinCobro, creadoPor: s.usuarioId });
    await this.bitacora.registrar({ entidad: 'tag', entidadId: id, privadaId: this.privadaId, accion: 'crear', despues: { numero, titularId, sinCobro, estadoAdmin: 'activo' } });
    return id;
  }

  async crearTag(titularId: string, d: CrearTagDto): Promise<TitularFichaDto> {
    const titular = await this.titular(titularId);
    this.lanzar(this.validarTags([{ numero: d.numero }], 0));
    const regla = await this.reglaAlta(titular.tipo as TipoTitularDto);
    this.exigirAltaSinCobro(titular.tipo as TipoTitularDto, regla);
    if (d.vehiculoId && !(await this.m.existsBy(Vehiculo, { id: d.vehiculoId, privadaId: this.privadaId, titularId }))) throw NO_ENCONTRADO();
    await this.verificarNumeros([d.numero]);
    await this.insertarTag(titularId, titular.unidadId, d.numero, d.vehiculoId ?? null, regla.sinCobro);
    return this.ficha(titularId);
  }

  async crearVehiculo(titularId: string, d: CrearVehiculoDto): Promise<TitularFichaDto> {
    await this.titular(titularId);
    this.lanzar(this.validarVehiculos([d], 'vehiculo'));
    const s = this.contexto.sesion();
    const id = randomUUID();
    await this.m.insert(Vehiculo, { id, empresaId: s.empresaId as string, privadaId: this.privadaId, titularId, marcaModelo: (d.marcaModelo as string).trim(), placas: (d.placas as string).trim(), placasNorm: placasNorm(d.placas as string), creadoPor: s.usuarioId });
    await this.bitacora.registrar({ entidad: 'vehiculo', entidadId: id, privadaId: this.privadaId, accion: 'crear', despues: { titularId, placas: d.placas } });
    return this.ficha(titularId);
  }

  // --- lecturas ---

  private async titular(id: string): Promise<Titular> {
    const t = await this.m.findOneBy(Titular, { id, privadaId: this.privadaId });
    if (!t) throw NO_ENCONTRADO();
    return t;
  }

  async ficha(id: string): Promise<TitularFichaDto> {
    const t = await this.titular(id);
    const ce = await contextoEstado(this.m, this.privadaId, this.config);
    const [unidad, vehiculos, tags, tickets, fiscales] = await Promise.all([
      t.unidadId ? this.m.findOneBy(Unidad, { id: t.unidadId }) : null,
      this.m.find(Vehiculo, { where: { titularId: id }, order: { placas: 'ASC' } }),
      this.m.find(Tag, { where: { titularId: id }, order: { numero: 'ASC' } }),
      this.m.find(Ticket, { where: { titularId: id }, order: { creadoEn: 'DESC' }, take: 20 }),
      this.m.find(DatosFiscales, { where: { titularId: id, activo: true } }),
    ]);
    const marbetes = vehiculos.length ? await this.m.find(Marbete, { where: { vehiculoId: In(vehiculos.map((v) => v.id)) } }) : [];
    return {
      id: t.id, tipo: t.tipo as TipoTitularDto, nombre: t.nombre, celular: t.celular, correo: t.correo, estado: t.estado as 'activo' | 'baja',
      motivoBaja: t.motivoBaja, tenencia: t.tenencia, razonSocial: t.razonSocial, conFactura: t.conFactura, escuela: t.escuela, puesto: t.puesto,
      alumno: t.alumno, nivel: t.nivel, dependenciaMotivo: t.dependenciaMotivo, comentarios: t.comentarios,
      unidad: unidad ? { id: unidad.id, clave: unidad.clave } : null,
      vehiculos: vehiculos.map((v) => ({ id: v.id, marcaModelo: v.marcaModelo, placas: v.placas, marbete: marbetes.find((x) => x.vehiculoId === v.id)?.folio ?? null })),
      tags: tags.map((x) => vistaTag(x, ce, vehiculos)),
      ultimosTickets: tickets.map((k) => ({ id: k.id, folio: k.folio, estado: k.estado, totalCentavos: k.totalCentavos, creadoEn: k.creadoEn.toISOString() })),
      datosFiscales: fiscales.map((f) => ({ id: f.id, rfc: f.rfc, razonSocial: f.razonSocial })),
    };
  }

  // --- ediciones (supervisor y administrador) ---

  async editar(id: string, d: EditarTitularDto): Promise<TitularFichaDto> {
    const actual = await this.titular(id);
    this.lanzar(this.validar(d, actual.tipo as TipoTitularDto, false));
    const s = this.contexto.sesion();
    const unidad = d.unidadId ? await this.unidadDePrivada(d.unidadId) : null;
    const cambios: Partial<Titular> = { actualizadoEn: new Date(), actualizadoPor: s.usuarioId };
    for (const k of ['nombre', 'correo', 'tenencia', 'razonSocial', 'conFactura', 'escuela', 'puesto', 'alumno', 'nivel', 'dependenciaMotivo', 'comentarios'] as const) {
      if (d[k] !== undefined) (cambios as Record<string, unknown>)[k] = d[k];
    }
    if (d.celular !== undefined) cambios.celular = lleno(d.celular) ? soloDigitos(d.celular) : null;
    if (unidad) cambios.unidadId = unidad.id;
    if (['nombre', 'celular', 'razonSocial', 'alumno'].some((k) => (d as Record<string, unknown>)[k] !== undefined)) {
      cambios.busqueda = normalizarTexto(`${d.nombre ?? actual.nombre} ${d.razonSocial ?? actual.razonSocial ?? ''} ${d.alumno ?? actual.alumno ?? ''} ${cambios.celular ?? actual.celular ?? ''}`);
    }
    await this.m.update(Titular, { id }, cambios as object);
    // Los TAGs que tenían la unidad del titular siguen a su titular (REQ-112).
    if (unidad && unidad.id !== actual.unidadId) await this.m.update(Tag, { titularId: id, unidadId: actual.unidadId ?? IsNull() }, { unidadId: unidad.id });
    const antes = Object.fromEntries(Object.keys(cambios).filter((k) => !['actualizadoEn', 'actualizadoPor', 'busqueda'].includes(k)).map((k) => [k, (actual as unknown as Record<string, unknown>)[k]]));
    const despues = Object.fromEntries(Object.keys(antes).map((k) => [k, (cambios as Record<string, unknown>)[k]]));
    await this.bitacora.registrar({ entidad: 'titular', entidadId: id, privadaId: this.privadaId, accion: 'editar', antes, despues });
    return this.ficha(id);
  }

  /** REQ-9: se conserva el historial; sus TAGs activos se cancelan y salen de la carga. */
  async baja(id: string, d: BajaDto): Promise<TitularFichaDto> {
    const t = await this.titular(id);
    if (!lleno(d.motivo)) throw new ErrorApi(422, 'MOTIVO_REQUERIDO', 'La baja necesita un motivo.');
    const s = this.contexto.sesion();
    await this.m.update(Titular, { id }, { estado: 'baja', motivoBaja: d.motivo, actualizadoEn: new Date(), actualizadoPor: s.usuarioId });
    const tags = await this.m.find(Tag, { where: { titularId: id } });
    for (const tag of tags.filter((x) => x.estadoAdmin !== 'cancelado')) {
      await this.m.update(Tag, { id: tag.id }, { estadoAdmin: 'cancelado', motivoEstado: `Baja del titular: ${d.motivo}`, actualizadoEn: new Date(), actualizadoPor: s.usuarioId });
      await this.bitacora.registrar({ entidad: 'tag', entidadId: tag.id, privadaId: this.privadaId, accion: 'cancelar', antes: { estadoAdmin: tag.estadoAdmin }, despues: { estadoAdmin: 'cancelado' }, motivo: `Baja del titular: ${d.motivo}` });
    }
    await this.bitacora.registrar({ entidad: 'titular', entidadId: id, privadaId: this.privadaId, accion: 'baja', antes: { estado: t.estado }, despues: { estado: 'baja' }, motivo: d.motivo });
    return this.ficha(id);
  }

  async editarVehiculo(id: string, d: EditarVehiculoDto): Promise<TitularFichaDto> {
    const v = await this.m.findOneBy(Vehiculo, { id, privadaId: this.privadaId });
    if (!v) throw NO_ENCONTRADO();
    const nuevo = { marcaModelo: d.marcaModelo ?? v.marcaModelo ?? '', placas: d.placas ?? v.placas };
    this.lanzar(this.validarVehiculos([nuevo], 'vehiculo'));
    await this.m.update(Vehiculo, { id }, { marcaModelo: nuevo.marcaModelo.trim(), placas: nuevo.placas.trim(), placasNorm: placasNorm(nuevo.placas), actualizadoEn: new Date(), actualizadoPor: this.contexto.sesion().usuarioId });
    await this.bitacora.registrar({ entidad: 'vehiculo', entidadId: id, privadaId: this.privadaId, accion: 'editar', antes: { marcaModelo: v.marcaModelo, placas: v.placas }, despues: nuevo });
    return this.ficha(v.titularId);
  }

  async editarTag(id: string, d: EditarTagDto): Promise<TitularFichaDto> {
    const tag = await this.m.findOneBy(Tag, { id, privadaId: this.privadaId });
    if (!tag) throw NO_ENCONTRADO();
    if (d.unidadId) await this.unidadDePrivada(d.unidadId);
    if (d.vehiculoId && !(await this.m.existsBy(Vehiculo, { id: d.vehiculoId, privadaId: this.privadaId, titularId: tag.titularId }))) throw NO_ENCONTRADO();
    const cambios = { ...(d.unidadId ? { unidadId: d.unidadId } : {}), ...(d.vehiculoId ? { vehiculoId: d.vehiculoId } : {}) };
    await this.m.update(Tag, { id }, { ...cambios, actualizadoEn: new Date(), actualizadoPor: this.contexto.sesion().usuarioId });
    await this.bitacora.registrar({ entidad: 'tag', entidadId: id, privadaId: this.privadaId, accion: 'editar', antes: { unidadId: tag.unidadId, vehiculoId: tag.vehiculoId }, despues: { unidadId: tag.unidadId, vehiculoId: tag.vehiculoId, ...cambios } });
    return this.ficha(tag.titularId);
  }

  /** REQ-28: sacar, reintegrar o cancelar, con motivo; queda en la bitácora (historial del TAG). */
  async cambiarEstado(id: string, d: CambiarEstadoTagDto): Promise<TagVistaDto> {
    const tag = await this.m.findOneBy(Tag, { id, privadaId: this.privadaId });
    if (!tag) throw NO_ENCONTRADO();
    if (!lleno(d.motivo)) throw new ErrorApi(422, 'MOTIVO_REQUERIDO', 'El cambio de estado necesita un motivo.');
    const hacia = { sacar: 'sacado', reintegrar: 'activo', cancelar: 'cancelado' }[d.accion];
    const validas: Record<string, string[]> = { sacar: ['activo'], reintegrar: ['sacado'], cancelar: ['activo', 'sacado', 'pendiente_activar'] };
    if (!validas[d.accion].includes(tag.estadoAdmin)) {
      throw new ErrorApi(422, 'TRANSICION_INVALIDA', `No se puede ${d.accion} un TAG que está ${tag.estadoAdmin}.`, { detalles: { estadoAdmin: tag.estadoAdmin, accion: d.accion } });
    }
    await this.m.update(Tag, { id }, { estadoAdmin: hacia, motivoEstado: d.motivo, actualizadoEn: new Date(), actualizadoPor: this.contexto.sesion().usuarioId });
    await this.bitacora.registrar({ entidad: 'tag', entidadId: id, privadaId: this.privadaId, accion: d.accion, antes: { estadoAdmin: tag.estadoAdmin }, despues: { estadoAdmin: hacia }, motivo: d.motivo });
    const actualizado = await this.m.findOneByOrFail(Tag, { id });
    const vehiculo = actualizado.vehiculoId ? await this.m.find(Vehiculo, { where: { id: actualizado.vehiculoId } }) : [];
    return vistaTag(actualizado, await contextoEstado(this.m, this.privadaId, this.config), vehiculo);
  }

  async historial(id: string): Promise<HistorialTagDto[]> {
    if (!(await this.m.existsBy(Tag, { id, privadaId: this.privadaId }))) throw NO_ENCONTRADO();
    const filas = await this.m.find(Bitacora, { where: { entidad: 'tag', entidadId: id }, order: { id: 'DESC' } });
    return filas.map((b) => ({ en: b.en.toISOString(), usuarioId: b.usuarioId, accion: b.accion, antes: b.antes, despues: b.despues, motivo: b.motivo }));
  }
}
