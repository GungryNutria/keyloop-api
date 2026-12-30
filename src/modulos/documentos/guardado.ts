import { Inject, Injectable, Logger } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { ALMACEN_ARCHIVOS, type AlmacenArchivos, ErrorAlmacen } from '../../comun/almacen-archivos';
import { ErrorApi } from '../../comun/error-api';
import { revisarPdf } from '../../core/documentos';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { DocumentoTitular } from '../../db/entidades';
import type { Tramo } from '../../db/tramo';
import { apagado } from './errores';
import { fotosAPdf } from './fotos';
import type { Recibidos } from './recepcion';

const RECHAZOS_PDF = {
  PDF_INVALIDO: 'El archivo no es un PDF que se pueda leer.',
  PDF_CON_CONTRASENA: 'El PDF tiene contraseña o está protegido. Guárdalo sin protección y súbelo otra vez.',
};

/** Otra petición igual ya dejó este mismo archivo: no es un error. */
export class YaEstaba extends Error {}

/** Lo que llegó en el formulario, ya revisado: un PDF o las fotos de una hoja. */
export interface ArchivoRecibido {
  huella: string;
  origen: 'pdf' | 'fotos';
  /** Cuántas fotos; nulo en un PDF. */
  paginas: number | null;
  datos: () => Promise<Buffer>;
}

export function archivoRecibido({ archivo, fotos = [] }: Recibidos): ArchivoRecibido {
  const pdf = archivo?.[0];
  if ((pdf ? 1 : 0) + (fotos.length > 0 ? 1 : 0) !== 1) throw new ErrorApi(400, 'ARCHIVO_REQUERIDO', 'Manda un PDF o de 1 a 20 fotos.');
  if (!pdf) return { huella: createHash('sha256').update(fotos.map((f) => f.huella).join()).digest('hex'), origen: 'fotos', paginas: fotos.length, datos: () => fotosAPdf(fotos.map((f) => f.foto)) };
  const rechazo = revisarPdf(pdf.pdf);
  if (rechazo) throw new ErrorApi(422, rechazo, RECHAZOS_PDF[rechazo]);
  return { huella: pdf.huella, origen: 'pdf', paginas: null, datos: () => Promise.resolve(pdf.pdf) };
}

export interface ArchivoListo {
  datos: Buffer;
  paginas: number | null;
}

/** De quién es: un titular, o un alta en espera (spec 050), que lo deja `en_espera` hasta ligarlo al titular nuevo. */
export type DestinoDocumento = { titularId: string; altaId?: never } | { altaId: string; titularId?: never };

export type PorGuardar<A> = DestinoDocumento & {
  tramo: Tramo;
  empresaId: string;
  privadaId: string;
  /** Quien lo sube, o quien atiende al que firma. */
  usuarioId: string;
  /** Spec 051: lo sube la persona con ese enlace de pre-registro. */
  enlaceRegistroId?: string | null;
  clase: string;
  /** Solo en `adicional` (spec 050, A4). */
  descripcion?: string | null;
  origen: 'pdf' | 'fotos' | 'firma';
  paginas: number | null;
  huella: string;
  /** Las reglas, antes de guardar y otra vez al activar (`bloquea`). Lanza `YaEstaba` si ya se había hecho lo mismo. */
  revisar: (bloquea: boolean) => Promise<A>;
  /** El archivo y, si se sabe hasta generarlo, cuántas hojas tiene. */
  datos: (a: A) => Promise<ArchivoListo>;
  /** Lo que se escribe junto con el documento, en la misma transacción. */
  activar: (a: A, documentoId: string, archivo: ArchivoListo) => Promise<void>;
};

/**
 * El único camino por el que un archivo de un titular llega al almacén (spec 045): al subirlo, al firmar en pantalla y al subir lo firmado en papel;
 * también en el alta, antes de que exista el titular (spec 050): entonces queda `en_espera` en vez de `activo`. La clave del objeto no cambia.
 * Una fila `pendiente` con la clave del objeto; el archivo al almacén, sin transacción; y la fila pasa a `activo` con lo suyo. Si algo falla queda
 * `fallido` y sin objeto; si el proceso muere a la mitad, la fila `pendiente` dice qué objeto quedó suelto (lo limpia G6).
 */
@Injectable()
export class GuardadoDocumentos {
  private readonly log = new Logger(GuardadoDocumentos.name);

  constructor(
    private readonly contexto: ContextoSolicitud,
    @Inject(ALMACEN_ARCHIVOS) private readonly configurado: AlmacenArchivos | null,
  ) {}

  private get m() {
    return this.contexto.manager();
  }

  get habilitado(): boolean {
    return this.configurado !== null;
  }

  /** El almacén, o 409 `DOCUMENTOS_APAGADOS`. */
  almacen(): AlmacenArchivos {
    if (!this.configurado) throw apagado();
    return this.configurado;
  }

  /** Termina bien también si el archivo ya estaba. */
  async guardar<A>(d: PorGuardar<A>): Promise<void> {
    const almacen = this.almacen();
    const id = randomUUID();
    const clave = `${d.empresaId}/${d.privadaId}/${id}.pdf`;
    let antes: A;
    try {
      antes = await d.tramo(async () => {
        const a = await d.revisar(false);
        await this.m.insert(DocumentoTitular, {
          id, empresaId: d.empresaId, privadaId: d.privadaId, creadoPor: d.usuarioId, titularId: d.titularId ?? null, altaId: d.altaId ?? null, enlaceRegistroId: d.enlaceRegistroId ?? null, clase: d.clase, descripcion: d.descripcion ?? null, estado: 'pendiente', clave, huella: d.huella, origen: d.origen, paginas: d.paginas,
        });
        return a;
      });
    } catch (e) {
      if (e instanceof YaEstaba) return;
      throw e;
    }
    try {
      const archivo = await d.datos(antes);
      await almacen.guardar(clave, archivo.datos);
      await d.tramo(async () => {
        await d.activar(await d.revisar(true), id, archivo);
        // Solo desde `pendiente`: si el borrado programado ya la dio por interrumpida, su archivo no puede quedar vigente.
        const { affected } = await this.m.update(DocumentoTitular, { id, estado: 'pendiente' }, { estado: d.altaId ? 'en_espera' : 'activo', bytes: archivo.datos.length, paginas: archivo.paginas, activoEn: () => 'now()', actualizadoEn: new Date(), actualizadoPor: d.usuarioId });
        if (!affected) throw new Error('La subida ya se había dado por interrumpida');
      });
    } catch (e) {
      // Si no se pudo descartar porque ya quedó activo, la base sí confirmó y solo se perdió su respuesta: está hecho.
      const quedo = await this.descartar(d.tramo, almacen, id, clave);
      if (quedo !== 'activo' && !(e instanceof YaEstaba)) throw this.traducir(e);
    }
  }

  /**
   * Lo que ya no se va a usar. La base decide primero: solo lo que sigue `pendiente` pasa a `fallido`, y solo entonces se borra el objeto. Así nunca se
   * borra un archivo vigente, aunque la confirmación se haya perdido en el camino. Lo que no se pueda borrar conserva su clave para limpiarlo (G6).
   */
  private async descartar(tramo: Tramo, almacen: AlmacenArchivos, id: string, clave: string): Promise<'fallido' | 'activo' | 'desconocido'> {
    try {
      const estado = await tramo(async () => {
        const r = await this.m.update(DocumentoTitular, { id, estado: 'pendiente' }, { estado: 'fallido', actualizadoEn: new Date() });
        return r.affected ? 'fallido' : (await this.m.findOneBy(DocumentoTitular, { id }))?.estado;
      });
      // `en_espera` (spec 050) es tan confirmado como `activo`: la subida a un alta en espera sí quedó.
      if (estado !== 'fallido') return estado === 'activo' || estado === 'en_espera' ? 'activo' : 'desconocido';
    } catch {
      this.log.error('No se pudo descartar una subida: su archivo queda sin borrar');
      return 'desconocido';
    }
    await almacen.borrar(clave)
      .then(() => tramo(() => this.m.update(DocumentoTitular, { id }, { objetoBorradoEn: () => 'now()' })))
      .catch((e: unknown) => this.anotar(e));
    return 'fallido';
  }

  /** El log dice qué operación falló, nunca de quién ni qué archivo. */
  anotar(e: unknown): void {
    if (e instanceof ErrorAlmacen) this.log.error(e.message);
  }

  /** Un fallo del almacén, como 503 `ALMACEN_NO_DISPONIBLE`; lo demás, igual. */
  traducir(e: unknown): unknown {
    if (!(e instanceof ErrorAlmacen)) return e;
    this.anotar(e);
    return new ErrorApi(503, 'ALMACEN_NO_DISPONIBLE', 'No se pudo llegar a los documentos. Intenta otra vez en unos minutos.');
  }
}
