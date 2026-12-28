import { BadRequestException, CallHandler, ExecutionContext, Inject, Injectable, NestInterceptor, ParseUUIDPipe, PayloadTooLargeException, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { createHash } from 'node:crypto';
import type { Readable } from 'node:stream';
import { catchError, finalize, type Observable } from 'rxjs';
import { ALMACEN_ARCHIVOS, type AlmacenArchivos } from '../../comun/almacen-archivos';
import { ErrorApi } from '../../comun/error-api';
import type { SesionActual } from '../../comun/sesion';
import { DocumentosService } from './documentos.service';
import { apagado } from './errores';
import { type FotoLista, prepararFoto } from './fotos';

/** Un PDF de hasta 10 MB, o hasta 20 fotos de hasta 10 MB cada una. */
export const MAX_ARCHIVO = 10 * 1024 * 1024;
export const MAX_FOTOS = 20;
export const LIMITES_SUBIDA = { fileSize: MAX_ARCHIVO, files: MAX_FOTOS + 1, fields: 4, fieldSize: 200, parts: MAX_FOTOS + 5 };
/** Cuánto acepta la ruta, para decirlo en el error; el límite lo pone su multer. */
export const MaximoMb = (mb: number) => SetMetadata('maximoMb', mb);
export const MAX_SUBIDAS = 3;
/** Sin recibir nada en este tiempo, la subida se corta (Node ya corta a los 5 minutos la que nunca termina). */
const SIN_DATOS_MS = 30_000;

/** Lo que `RecepcionDocumentos` deja en `req.files`. `huella`: SHA-256 de lo recibido, para reconocer un reintento. */
export interface PdfRecibido {
  huella: string;
  pdf: Buffer;
}
export interface FotoRecibida {
  huella: string;
  foto: FotoLista;
}
export interface Recibidos {
  archivo?: PdfRecibido[];
  fotos?: FotoRecibida[];
}

interface ArchivoEntrante {
  fieldname: string;
  stream: Readable & { truncated?: boolean };
}
type Listo = (error: unknown, info?: object) => void;

/**
 * Motor de multer que nunca escribe en disco y reduce cada foto en cuanto llega: la siguiente no se lee hasta terminar la anterior (el navegador
 * espera), así que cada subida tiene en memoria una sola foto original y las demás ya reducidas.
 */
export class RecepcionDocumentos {
  private readonly turnos = new WeakMap<object, { cola: Promise<void>; fotos: number }>();

  _handleFile(req: object, archivo: ArchivoEntrante, listo: Listo): void {
    const turno = this.turnos.get(req) ?? { cola: Promise.resolve(), fotos: 0 };
    this.turnos.set(req, turno);
    const numero = archivo.fieldname === 'fotos' ? ++turno.fotos : 0;
    // Un corte antes de su turno no debe quedar como error sin atender.
    archivo.stream.on('error', () => undefined);
    turno.cola = turno.cola.then(() => this.recibir(archivo, numero)).then((info) => listo(null, info), (e: unknown) => listo(e));
  }

  _removeFile(_req: object, archivo: Partial<PdfRecibido & FotoRecibida>, listo: (error: Error | null) => void): void {
    delete archivo.pdf;
    delete archivo.foto;
    listo(null);
  }

  private async recibir({ stream }: ArchivoEntrante, numero: number): Promise<object> {
    const partes: Buffer[] = [];
    for await (const p of stream) partes.push(p as Buffer);
    if (stream.truncated) return {}; // multer ya lo está rechazando por tamaño
    const datos = Buffer.concat(partes);
    partes.length = 0;
    const huella = createHash('sha256').update(datos).digest('hex');
    if (numero === 0) return { huella, pdf: datos } satisfies PdfRecibido;
    const foto = await prepararFoto(datos);
    if (!foto) throw new ErrorApi(422, 'FOTO_INVALIDA', `La foto ${numero} no se pudo leer. Tómala otra vez o sube un PDF.`, { detalles: { foto: numero } });
    return { huella, foto } satisfies FotoRecibida;
  }
}

/** A lo más 3 subidas a la vez (una foto ocupa memoria al convertirse), revisado antes de leer el cuerpo. Va antes que el interceptor de multer. */
@Injectable()
export class CupoSubidas implements NestInterceptor {
  private enCurso = 0;

  constructor(
    @Inject(ALMACEN_ARCHIVOS) private readonly almacen: AlmacenArchivos | null,
    private readonly reflector: Reflector,
  ) {}

  intercept(ctx: ExecutionContext, siguiente: CallHandler): Observable<unknown> {
    if (!this.almacen) throw apagado();
    if (this.enCurso >= MAX_SUBIDAS) throw new ErrorApi(429, 'SUBIDAS_OCUPADAS', 'Se están subiendo otros documentos. Intenta en un momento.');
    this.enCurso++;
    const req = ctx.switchToHttp().getRequest<Request>();
    req.setTimeout(SIN_DATOS_MS, () => void (req.complete || req.destroy()));
    return siguiente.handle().pipe(
      catchError((e: unknown) => {
        if (e instanceof PayloadTooLargeException) throw new ErrorApi(413, 'ARCHIVO_DEMASIADO_GRANDE', `El archivo pesa más de ${this.reflector.get<number | undefined>('maximoMb', ctx.getHandler()) ?? MAX_ARCHIVO / 1024 / 1024} MB.`);
        // multer avisa la foto 21 como un campo de más.
        if (e instanceof BadRequestException && !(e instanceof ErrorApi) && e.message.endsWith(' - fotos')) throw new ErrorApi(400, 'DEMASIADAS_FOTOS', `Son más de ${MAX_FOTOS} fotos.`);
        throw e;
      }),
      finalize(() => {
        this.enCurso--;
        req.setTimeout(0);
      }),
    );
  }
}

/** Revisa que el titular sea de la privada y se le reciban documentos antes de leer el archivo. Va entre `CupoSubidas` y multer. */
@Injectable()
export class TitularRecibe implements NestInterceptor {
  constructor(private readonly documentos: DocumentosService) {}

  async intercept(ctx: ExecutionContext, siguiente: CallHandler): Promise<Observable<unknown>> {
    const req = ctx.switchToHttp().getRequest<Request & { sesion: SesionActual }>();
    await this.documentos.exigirQueReciba(req.sesion, await new ParseUUIDPipe().transform(req.params.id as string, { type: 'param' }));
    return siguiente.handle();
  }
}
