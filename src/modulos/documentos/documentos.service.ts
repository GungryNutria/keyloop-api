import { Inject, Injectable } from '@nestjs/common';
import type { Readable } from 'node:stream';
import { DataSource, In, Not } from 'typeorm';
import { ErrorApi } from '../../comun/error-api';
import type { SesionActual } from '../../comun/sesion';
import type { CatalogoTextos } from '../../comun/textos-firma';
import { archivosAceptados, archivosFaltantes, archivosRequeridos, type ClaseDocumento } from '../../core/documentos';
import { puede } from '../../core/matriz';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { DocumentoTitular, Titular, Usuario } from '../../db/entidades';
import { tramosDe } from '../../db/tramo';
import { BitacoraService } from '../bitacora/bitacora.service';
import { enlaceDe, firmasDe } from '../firmas/pendientes';
import { TEXTOS_FIRMA } from '../firmas/textos.provider';
import type { DocumentosTitularDto, SubirDocumentoDto } from './documentos.dto';
import { archivoRecibido, GuardadoDocumentos, YaEstaba } from './guardado';
import type { Recibidos } from './recepcion';

const NO_ENCONTRADO = () => new ErrorApi(404, 'NO_ENCONTRADO', 'No se encontró lo que buscas.');
const EN_BAJA = () => new ErrorApi(409, 'TITULAR_EN_BAJA', 'El titular está dado de baja: no se le agregan documentos.');
const NO_APLICA = () => new ErrorApi(422, 'DOCUMENTO_NO_APLICA', 'Ese documento no se le pide a esta persona.');

/**
 * Los archivos de un titular (spec 045). Subir y abrir son `@SinTransaccion()`: el cuerpo del cliente y el almacén pueden tardar, así que la base se
 * usa en tramos cortos y nunca queda una conexión esperando. El log solo dice qué operación falló, nunca de quién ni qué archivo.
 */
@Injectable()
export class DocumentosService {
  constructor(
    private readonly contexto: ContextoSolicitud,
    private readonly bitacora: BitacoraService,
    @Inject(DataSource) private readonly ds: DataSource,
    private readonly guardado: GuardadoDocumentos,
    @Inject(TEXTOS_FIRMA) private readonly textos: CatalogoTextos,
  ) {}

  private get m() {
    return this.contexto.manager();
  }
  private get privadaId(): string {
    return this.contexto.sesion().privadaActivaId as string;
  }

  /** Una transacción corta con el contexto de la sesión. */
  private tramo<T>(s: SesionActual, fn: () => Promise<T>): Promise<T> {
    return tramosDe(this.ds, this.contexto, s)(fn);
  }

  // --- lista ---

  async listar(titularId: string): Promise<DocumentosTitularDto> {
    const t = await this.m.findOneBy(Titular, { id: titularId, privadaId: this.privadaId });
    if (!t) throw NO_ENCONTRADO();
    if (!this.guardado.habilitado) return { habilitado: false, acepta: [], requeridos: [], faltan: [], documentos: [], firmas: [], firmasPendientes: [], enlaceFirma: null };
    const filas = await this.m.find(DocumentoTitular, { where: { titularId, privadaId: this.privadaId, estado: 'activo', origen: Not('firma') }, order: { activoEn: 'ASC' } });
    const personas = filas.length ? await this.m.find(Usuario, { where: { id: In(filas.map((f) => f.creadoPor)) }, select: { id: true, nombre: true } }) : [];
    return {
      habilitado: true, acepta: archivosAceptados(t.tipo, t.tenencia), requeridos: archivosRequeridos(t.tipo, t.tenencia), faltan: archivosFaltantes(t.tipo, t.tenencia, filas.map((f) => f.clase)),
      documentos: filas.map((f) => ({
        id: f.id, clase: f.clase as ClaseDocumento, origen: f.origen as 'pdf' | 'fotos', paginas: f.paginas, bytes: f.bytes as number, subidoEn: (f.activoEn as Date).toISOString(),
        subidoPor: { id: f.creadoPor as string, nombre: personas.find((p) => p.id === f.creadoPor)?.nombre ?? '' },
      })),
      ...(await firmasDe(this.m, this.textos, t)),
      enlaceFirma: await enlaceDe(this.m, t),
    };
  }

  // --- subir ---

  async subir(s: SesionActual, titularId: string, d: SubirDocumentoDto, recibidos: Recibidos): Promise<DocumentosTitularDto> {
    this.guardado.almacen();
    const archivo = archivoRecibido(recibidos);
    const { origen, paginas, huella } = archivo;
    await this.guardado.guardar({
      tramo: (fn) => this.tramo(s, fn), empresaId: s.empresaId, privadaId: s.privadaActivaId as string, usuarioId: s.usuarioId, titularId, clase: d.clase, origen, paginas, huella,
      revisar: (bloquea) => this.revisar(titularId, d, huella, bloquea),
      datos: async () => ({ datos: await archivo.datos(), paginas }),
      activar: async (anterior, id) => {
        if (anterior) await this.m.update(DocumentoTitular, { id: anterior.id }, { estado: 'reemplazado', bajaEn: () => 'now()', bajaPor: s.usuarioId, actualizadoEn: new Date(), actualizadoPor: s.usuarioId });
        await this.bitacora.registrar({
          entidad: 'documento', entidadId: id, privadaId: this.privadaId, accion: anterior ? 'reemplazar' : 'adjuntar', despues: { titularId, clase: d.clase, origen, ...(anterior ? { reemplazaA: anterior.id } : {}) },
        });
      },
    });
    return this.tramo(s, () => this.listar(titularId));
  }

  /** Antes de recibir el archivo: el titular es de la privada, está activo y se le piden documentos. */
  exigirQueReciba(s: SesionActual, titularId: string): Promise<void> {
    return this.tramo(s, async () => {
      const t = await this.m.findOneBy(Titular, { id: titularId, privadaId: this.privadaId });
      if (!t) throw NO_ENCONTRADO();
      if (t.estado === 'baja') throw EN_BAJA();
      if (archivosAceptados(t.tipo, t.tenencia).length === 0) throw NO_APLICA();
    });
  }

  /** Las reglas de una subida, antes de mandar el archivo y otra vez al activarlo con el titular bloqueado. Devuelve el que se reemplaza. */
  private async revisar(titularId: string, d: SubirDocumentoDto, huella: string, bloquea: boolean): Promise<DocumentoTitular | null> {
    const q = this.m.createQueryBuilder(Titular, 't').where('t.id = :id AND t.privadaId = :p', { id: titularId, p: this.privadaId });
    const t = await (bloquea ? q.setLock('pessimistic_write') : q).getOne();
    if (!t) throw NO_ENCONTRADO();
    if (t.estado === 'baja') throw EN_BAJA();
    if (!archivosAceptados(t.tipo, t.tenencia).includes(d.clase)) throw NO_APLICA();
    const actual = await this.m.findOneBy(DocumentoTitular, { titularId, clase: d.clase, estado: 'activo' });
    if (actual?.huella === huella) throw new YaEstaba();
    if ((actual?.id ?? undefined) !== d.reemplaza) {
      if (actual) throw new ErrorApi(409, 'DOCUMENTO_YA_EXISTE', 'Ya hay un documento de ese tipo. Actualiza y vuelve a intentar.', { detalles: { documentoId: actual.id } });
      throw new ErrorApi(409, 'DOCUMENTO_CAMBIO', 'El documento que ibas a reemplazar ya no está. Actualiza y vuelve a intentar.');
    }
    const rol = this.contexto.sesion().rol;
    if (actual && !puede('documento.abrir', rol)) throw new ErrorApi(403, 'SIN_PERMISO', 'No tienes permiso para esta acción.', { detalles: { accion: 'documento.abrir', rolRequerido: ['supervisor', 'administrador'] } });
    return actual;
  }

  // --- abrir ---

  /** `bytes` es el de la base: el almacén no siempre dice el tamaño. El permiso y el registro van en su propia transacción, ya confirmada, antes de pedir el archivo: toda entrega está en la bitácora. */
  async abrir(s: SesionActual, id: string): Promise<{ flujo: Readable; bytes: number }> {
    const almacen = this.guardado.almacen();
    const { clave, bytes } = await this.tramo(s, async () => {
      const f = await this.activo(id);
      await this.bitacora.registrar({ entidad: 'documento', entidadId: id, privadaId: this.privadaId, accion: 'abrir', despues: { titularId: f.titularId, clase: f.clase } });
      return { clave: f.clave, bytes: f.bytes as number };
    });
    try {
      return { flujo: await almacen.abrir(clave), bytes };
    } catch (e) {
      throw this.guardado.traducir(e);
    }
  }

  private async activo(id: string): Promise<DocumentoTitular> {
    const f = await this.m.findOneBy(DocumentoTitular, { id, privadaId: this.privadaId, estado: 'activo' });
    if (!f) throw NO_ENCONTRADO();
    return f;
  }

  // --- eliminar ---

  /** Deja de verse y de contar; el objeto se borra del almacén a los 30 días (G6). */
  async eliminar(id: string, motivo: string | undefined): Promise<DocumentosTitularDto> {
    this.guardado.almacen();
    if (!motivo?.trim()) throw new ErrorApi(422, 'MOTIVO_REQUERIDO', 'Escribe por qué se elimina.');
    const s = this.contexto.sesion();
    const f = await this.activo(id);
    if (f.origen === 'firma') throw new ErrorApi(409, 'DOCUMENTO_FIRMADO', 'Un documento firmado no se elimina.');
    const r = await this.m.update(DocumentoTitular, { id, estado: 'activo' }, { estado: 'eliminado', bajaEn: () => 'now()', bajaPor: s.usuarioId, motivoBaja: motivo.trim(), actualizadoEn: new Date(), actualizadoPor: s.usuarioId });
    if (!r.affected) throw NO_ENCONTRADO();
    await this.bitacora.registrar({ entidad: 'documento', entidadId: id, privadaId: this.privadaId, accion: 'eliminar', antes: { estado: 'activo' }, despues: { titularId: f.titularId, clase: f.clase }, motivo: motivo.trim() });
    return this.listar(f.titularId);
  }
}
