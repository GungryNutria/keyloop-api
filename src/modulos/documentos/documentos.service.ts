import { Inject, Injectable, Logger } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import type { Readable } from 'node:stream';
import { DataSource, In } from 'typeorm';
import { ALMACEN_ARCHIVOS, type AlmacenArchivos, ErrorAlmacen } from '../../comun/almacen-archivos';
import { ErrorApi } from '../../comun/error-api';
import type { SesionActual } from '../../comun/sesion';
import { archivosAceptados, archivosFaltantes, archivosRequeridos, type ClaseDocumento, revisarPdf } from '../../core/documentos';
import { puede } from '../../core/matriz';
import { conContexto } from '../../db/contexto';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { DocumentoTitular, Titular, Usuario } from '../../db/entidades';
import { BitacoraService } from '../bitacora/bitacora.service';
import type { DocumentosTitularDto, SubirDocumentoDto } from './documentos.dto';
import { fotosAPdf } from './fotos';
import { apagado } from './errores';
import type { Recibidos } from './recepcion';

const NO_ENCONTRADO = () => new ErrorApi(404, 'NO_ENCONTRADO', 'No se encontró lo que buscas.');
const EN_BAJA = () => new ErrorApi(409, 'TITULAR_EN_BAJA', 'El titular está dado de baja: no se le agregan documentos.');
const NO_APLICA = () => new ErrorApi(422, 'DOCUMENTO_NO_APLICA', 'Ese documento no se le pide a esta persona.');
const RECHAZOS_PDF = {
  PDF_INVALIDO: 'El archivo no es un PDF que se pueda leer.',
  PDF_CON_CONTRASENA: 'El PDF tiene contraseña o está protegido. Guárdalo sin protección y súbelo otra vez.',
};
/** Otra petición igual ya dejó este mismo archivo: no es un error. */
class YaEstaba extends Error {}

/**
 * Los archivos de un titular (spec 045). Subir y abrir son `@SinTransaccion()`: el cuerpo del cliente y el almacén pueden tardar, así que la base se
 * usa en tramos cortos y nunca queda una conexión esperando. El log solo dice qué operación falló, nunca de quién ni qué archivo.
 */
@Injectable()
export class DocumentosService {
  private readonly log = new Logger(DocumentosService.name);

  constructor(
    private readonly contexto: ContextoSolicitud,
    private readonly bitacora: BitacoraService,
    @Inject(DataSource) private readonly ds: DataSource,
    @Inject(ALMACEN_ARCHIVOS) private readonly almacen: AlmacenArchivos | null,
  ) {}

  private get m() {
    return this.contexto.manager();
  }
  private get privadaId(): string {
    return this.contexto.sesion().privadaActivaId as string;
  }

  private listo(): AlmacenArchivos {
    if (!this.almacen) throw apagado();
    return this.almacen;
  }

  /** Una transacción corta con el contexto de la sesión. */
  private tramo<T>(s: SesionActual, fn: () => Promise<T>): Promise<T> {
    return conContexto(this.ds, { empresaId: s.empresaId, privadas: s.privadas, privadaId: s.privadaActivaId, rol: s.rol }, (m) => this.contexto.ejecutar(m, s, fn));
  }

  // --- lista ---

  async listar(titularId: string): Promise<DocumentosTitularDto> {
    const t = await this.m.findOneBy(Titular, { id: titularId, privadaId: this.privadaId });
    if (!t) throw NO_ENCONTRADO();
    if (!this.almacen) return { habilitado: false, acepta: [], requeridos: [], faltan: [], documentos: [] };
    const filas = await this.m.find(DocumentoTitular, { where: { titularId, privadaId: this.privadaId, estado: 'activo' }, order: { activoEn: 'ASC' } });
    const personas = filas.length ? await this.m.find(Usuario, { where: { id: In(filas.map((f) => f.creadoPor)) }, select: { id: true, nombre: true } }) : [];
    return {
      habilitado: true, acepta: archivosAceptados(t.tipo, t.tenencia), requeridos: archivosRequeridos(t.tipo, t.tenencia), faltan: archivosFaltantes(t.tipo, t.tenencia, filas.map((f) => f.clase)),
      documentos: filas.map((f) => ({
        id: f.id, clase: f.clase as ClaseDocumento, origen: f.origen as 'pdf' | 'fotos', paginas: f.paginas, bytes: f.bytes as number, subidoEn: (f.activoEn as Date).toISOString(),
        subidoPor: { id: f.creadoPor as string, nombre: personas.find((p) => p.id === f.creadoPor)?.nombre ?? '' },
      })),
    };
  }

  // --- subir ---

  /**
   * Tres pasos: una fila `pendiente` con la clave del objeto; el archivo al almacén, sin transacción; y la fila pasa a `activo`. Si algo falla, el
   * objeto se borra y la fila queda `fallido`; si el proceso muere a la mitad, la fila `pendiente` dice qué objeto quedó suelto (lo limpia G6).
   */
  async subir(s: SesionActual, titularId: string, d: SubirDocumentoDto, recibidos: Recibidos): Promise<DocumentosTitularDto> {
    const almacen = this.listo();
    const pdf = recibidos.archivo?.[0];
    const fotos = recibidos.fotos ?? [];
    if ((pdf ? 1 : 0) + (fotos.length > 0 ? 1 : 0) !== 1) throw new ErrorApi(400, 'ARCHIVO_REQUERIDO', 'Manda un PDF o de 1 a 20 fotos.');
    const rechazo = pdf ? revisarPdf(pdf.pdf) : null;
    if (rechazo) throw new ErrorApi(422, rechazo, RECHAZOS_PDF[rechazo]);
    const huella = pdf ? pdf.huella : createHash('sha256').update(fotos.map((f) => f.huella).join()).digest('hex');

    const id = randomUUID();
    const clave = `${s.empresaId}/${s.privadaActivaId}/${id}.pdf`;
    try {
      await this.tramo(s, async () => {
        await this.revisar(titularId, d, huella, false);
        await this.m.insert(DocumentoTitular, { id, empresaId: s.empresaId, privadaId: this.privadaId, creadoPor: s.usuarioId, titularId, clase: d.clase, estado: 'pendiente', clave, huella, origen: pdf ? 'pdf' : 'fotos', paginas: pdf ? null : fotos.length });
      });
    } catch (e) {
      if (e instanceof YaEstaba) return this.tramo(s, () => this.listar(titularId));
      throw e;
    }
    try {
      const datos = pdf ? pdf.pdf : await fotosAPdf(fotos.map((f) => f.foto));
      await almacen.guardar(clave, datos);
      return await this.tramo(s, async () => {
        const anterior = await this.revisar(titularId, d, huella, true);
        const ahora = { actualizadoEn: new Date(), actualizadoPor: s.usuarioId };
        if (anterior) await this.m.update(DocumentoTitular, { id: anterior.id }, { estado: 'reemplazado', bajaEn: () => 'now()', bajaPor: s.usuarioId, ...ahora });
        // Solo desde `pendiente`: si el borrado programado ya la dio por interrumpida, su archivo no puede quedar vigente.
        const { affected } = await this.m.update(DocumentoTitular, { id, estado: 'pendiente' }, { estado: 'activo', bytes: datos.length, activoEn: () => 'now()', ...ahora });
        if (!affected) throw new Error('La subida ya se había dado por interrumpida');
        await this.bitacora.registrar({
          entidad: 'documento', entidadId: id, privadaId: this.privadaId, accion: anterior ? 'reemplazar' : 'adjuntar',
          despues: { titularId, clase: d.clase, origen: pdf ? 'pdf' : 'fotos', ...(anterior ? { reemplazaA: anterior.id } : {}) },
        });
        return this.listar(titularId);
      });
    } catch (e) {
      // Si no se pudo descartar porque ya quedó activo, la base sí confirmó y solo se perdió su respuesta: la subida está hecha.
      const quedo = await this.descartar(s, almacen, id, clave);
      if (quedo === 'activo' || e instanceof YaEstaba) return this.tramo(s, () => this.listar(titularId));
      throw this.traducir(e);
    }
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

  /**
   * Lo que ya no se va a usar. La base decide primero: solo lo que sigue `pendiente` pasa a `fallido`, y solo entonces se borra el objeto. Así nunca se
   * borra un archivo vigente, aunque la confirmación se haya perdido en el camino. Lo que no se pueda borrar conserva su clave para limpiarlo (G6).
   */
  private async descartar(s: SesionActual, almacen: AlmacenArchivos, id: string, clave: string): Promise<'fallido' | 'activo' | 'desconocido'> {
    try {
      const estado = await this.tramo(s, async () => {
        const r = await this.m.update(DocumentoTitular, { id, estado: 'pendiente' }, { estado: 'fallido', actualizadoEn: new Date() });
        return r.affected ? 'fallido' : (await this.m.findOneBy(DocumentoTitular, { id }))?.estado;
      });
      if (estado !== 'fallido') return estado === 'activo' ? 'activo' : 'desconocido';
    } catch {
      this.log.error('No se pudo descartar una subida: su archivo queda sin borrar');
      return 'desconocido';
    }
    await almacen.borrar(clave)
      .then(() => this.tramo(s, () => this.m.update(DocumentoTitular, { id }, { objetoBorradoEn: () => 'now()' })))
      .catch((e: unknown) => this.anotar(e));
    return 'fallido';
  }

  // --- abrir ---

  /** `bytes` es el de la base: el almacén no siempre dice el tamaño. El permiso y el registro van en su propia transacción, ya confirmada, antes de pedir el archivo: toda entrega está en la bitácora. */
  async abrir(s: SesionActual, id: string): Promise<{ flujo: Readable; bytes: number }> {
    const almacen = this.listo();
    const { clave, bytes } = await this.tramo(s, async () => {
      const f = await this.activo(id);
      await this.bitacora.registrar({ entidad: 'documento', entidadId: id, privadaId: this.privadaId, accion: 'abrir', despues: { titularId: f.titularId, clase: f.clase } });
      return { clave: f.clave, bytes: f.bytes as number };
    });
    try {
      return { flujo: await almacen.abrir(clave), bytes };
    } catch (e) {
      throw this.traducir(e);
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
    this.listo();
    if (!motivo?.trim()) throw new ErrorApi(422, 'MOTIVO_REQUERIDO', 'Escribe por qué se elimina.');
    const s = this.contexto.sesion();
    const f = await this.activo(id);
    const r = await this.m.update(DocumentoTitular, { id, estado: 'activo' }, { estado: 'eliminado', bajaEn: () => 'now()', bajaPor: s.usuarioId, motivoBaja: motivo.trim(), actualizadoEn: new Date(), actualizadoPor: s.usuarioId });
    if (!r.affected) throw NO_ENCONTRADO();
    await this.bitacora.registrar({ entidad: 'documento', entidadId: id, privadaId: this.privadaId, accion: 'eliminar', antes: { estado: 'activo' }, despues: { titularId: f.titularId, clase: f.clase }, motivo: motivo.trim() });
    return this.listar(f.titularId);
  }

  // --- errores ---

  private anotar(e: unknown): void {
    if (e instanceof ErrorAlmacen) this.log.error(e.message);
  }

  private traducir(e: unknown): unknown {
    if (!(e instanceof ErrorAlmacen)) return e;
    this.anotar(e);
    return new ErrorApi(503, 'ALMACEN_NO_DISPONIBLE', 'No se pudo llegar a los documentos. Intenta otra vez en unos minutos.');
  }
}
