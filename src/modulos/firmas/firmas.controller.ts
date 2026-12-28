import { Body, CallHandler, Controller, ExecutionContext, Get, HttpCode, Injectable, Module, NestInterceptor, Param, ParseUUIDPipe, Post, Put, Res, StreamableFile, UploadedFiles, UseInterceptors } from '@nestjs/common';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import { ApiBody, ApiConsumes, ApiExtraModels, ApiOkResponse, ApiProduces, getSchemaPath } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import type { Readable } from 'node:stream';
import type { Observable } from 'rxjs';
import { Permiso, Sesion, SinTransaccion } from '../../comun/decoradores';
import type { SesionActual } from '../../comun/sesion';
import { DocumentosModule } from '../documentos/documentos.controller';
import { DocumentosTitularDto } from '../documentos/documentos.dto';
import { CupoSubidas, LIMITES_SUBIDA, MAX_FOTOS, MaximoMb, RecepcionDocumentos, type Recibidos } from '../documentos/recepcion';
import { DocumentosFirmaService } from './documentos-firma.service';
import { DocumentoFirmaDto, FirmaEnPapelDto, FirmarDto, GuardarCamposDto, ImprimirFirmaDto, PublicarDocumentoFirmaDto, SubirDocumentoFirmaDto, VistaPreviaFirmaDto } from './firmas.dto';
import { FirmasService } from './firmas.service';

const MAX_ORIGINAL_MB = 4;

/** Un PDF que no se guarda en el navegador; si quien lo pidió se va, se deja de leer. */
function entregar(res: Response, bytes: number, flujo: Readable | Buffer): StreamableFile {
  res.set({ 'Content-Type': 'application/pdf', 'Content-Length': String(bytes), 'Content-Disposition': 'inline; filename="documento.pdf"', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store' });
  if (Buffer.isBuffer(flujo)) return new StreamableFile(flujo);
  res.on('close', () => flujo.destroy());
  return new StreamableFile(flujo);
}

/**
 * Los PDF que se firman (spec 045, G3a). Todo es del administrador, salvo ver el vigente sin firmar. Sin el almacén configurado, lo que toca archivos
 * responde 409 `DOCUMENTOS_APAGADOS`.
 */
@Controller('documentos-firma')
export class DocumentosFirmaController {
  constructor(private readonly documentos: DocumentosFirmaService) {}

  /** Borradores, vigentes y retiradas; de cada documento, primero el borrador y luego de la más nueva a la más vieja. */
  @Get()
  @Permiso('config.administrar')
  @ApiOkResponse({ type: DocumentoFirmaDto, isArray: true })
  listar(): Promise<DocumentoFirmaDto[]> {
    return this.documentos.listar();
  }

  /**
   * Queda como borrador, en lugar del que hubiera de ese documento. 413 `ARCHIVO_DEMASIADO_GRANDE`; 422 `PDF_CON_CONTRASENA`, `PDF_INVALIDO`,
   * `PDF_CON_FORMULARIO`, `PDF_CON_FIRMA_DIGITAL`, `PDF_CON_SCRIPTS` o `PDF_DEMASIADAS_PAGINAS`; 429 `SUBIDAS_OCUPADAS`; 503 `ALMACEN_NO_DISPONIBLE`.
   */
  @Post()
  @Permiso('config.administrar')
  @SinTransaccion()
  @MaximoMb(MAX_ORIGINAL_MB)
  @ApiConsumes('multipart/form-data')
  @ApiExtraModels(SubirDocumentoFirmaDto)
  @ApiBody({ schema: { allOf: [{ $ref: getSchemaPath(SubirDocumentoFirmaDto) }, { type: 'object', required: ['archivo'], properties: { archivo: { type: 'string', format: 'binary' } } }] } })
  @ApiOkResponse({ type: DocumentoFirmaDto })
  @UseInterceptors(CupoSubidas, FileFieldsInterceptor([{ name: 'archivo', maxCount: 1 }], { storage: new RecepcionDocumentos(), limits: { fileSize: MAX_ORIGINAL_MB * 1024 * 1024, files: 1, fields: 4, fieldSize: 200, parts: 6 } }))
  subir(@Sesion() s: SesionActual, @Body() d: SubirDocumentoFirmaDto, @UploadedFiles() archivos: Recibidos | undefined): Promise<DocumentoFirmaDto> {
    return this.documentos.subir(s, d, archivos ?? {});
  }

  /** Reemplaza todos los recuadros del borrador. 400 `VALIDACION` (`campos.N`); 409 `DOCUMENTO_PUBLICADO`. */
  @Put(':id/campos')
  @Permiso('config.administrar')
  @ApiOkResponse({ type: DocumentoFirmaDto })
  campos(@Param('id', ParseUUIDPipe) id: string, @Body() d: GuardarCamposDto): Promise<DocumentoFirmaDto> {
    return this.documentos.guardarCampos(id, d.campos);
  }

  /** Cómo queda, con datos de ejemplo y el mismo código que firma. No guarda nada. */
  @Post(':id/vista-previa')
  @HttpCode(200)
  @Permiso('config.administrar')
  @SinTransaccion()
  @ApiProduces('application/pdf')
  async vistaPrevia(@Sesion() s: SesionActual, @Param('id', ParseUUIDPipe) id: string, @Body() d: VistaPreviaFirmaDto, @Res({ passthrough: true }) res: Response): Promise<StreamableFile> {
    const pdf = await this.documentos.vistaPrevia(s, id, d.campos);
    return entregar(res, pdf.length, pdf);
  }

  /**
   * Pasa a ser la vigente y ya no cambia. 409 `DOCUMENTO_PUBLICADO`; 422 `FALTAN_CAMPOS` (`detalles.faltan`) o `AVISO_NO_VIGENTE` (`detalles.vigente`).
   */
  @Post(':id/publicar')
  @HttpCode(200)
  @Permiso('config.administrar')
  @ApiOkResponse({ type: DocumentoFirmaDto })
  publicar(@Param('id', ParseUUIDPipe) id: string, @Body() d: PublicarDocumentoFirmaDto): Promise<DocumentoFirmaDto> {
    return this.documentos.publicar(id, d.exigeFirmarOtraVez);
  }

  /** El PDF sin firmar, para leerlo. Los tres roles, el vigente; el administrador, también borradores y retiradas. */
  @Get(':id/archivo')
  @Permiso('documento.firmar')
  @SinTransaccion()
  @ApiProduces('application/pdf')
  async archivo(@Sesion() s: SesionActual, @Param('id', ParseUUIDPipe) id: string, @Res({ passthrough: true }) res: Response): Promise<StreamableFile> {
    const { flujo, bytes } = await this.documentos.archivo(s, id);
    return entregar(res, bytes, flujo);
  }
}

/** Revisa que el titular sea de la privada y firme documentos antes de leer el archivo. Va entre `CupoSubidas` y multer. */
@Injectable()
export class TitularFirma implements NestInterceptor {
  constructor(private readonly firmas: FirmasService) {}

  async intercept(ctx: ExecutionContext, siguiente: CallHandler): Promise<Observable<unknown>> {
    const req = ctx.switchToHttp().getRequest<Request & { sesion: SesionActual }>();
    await this.firmas.exigirQueFirme(req.sesion, await new ParseUUIDPipe().transform(req.params.id as string, { type: 'param' }));
    return siguiente.handle();
  }
}

/**
 * Firmar (spec 045, G3b): los tres roles. Las tres rutas responden 404 si el titular o la versión no existen, 409 `TITULAR_EN_BAJA`, 409
 * `DOCUMENTO_NO_VIGENTE` (`detalles.vigenteId`) y 422 `DOCUMENTO_NO_APLICA`. Las que guardan devuelven la lista del titular.
 */
@Controller('titulares/:id/firmas')
@Permiso('documento.firmar')
@SinTransaccion()
export class FirmasController {
  constructor(private readonly firmas: FirmasService) {}

  /**
   * En pantalla. Repetir el mismo envío no firma otra vez. 409 `YA_FIRMADO` o `DATOS_CAMBIARON`; 422 `TRAZO_INVALIDO` o `LECTURA_INCOMPLETA`; 503
   * `ALMACEN_NO_DISPONIBLE`, sin firma.
   */
  @Post()
  @ApiOkResponse({ type: DocumentosTitularDto })
  firmar(@Sesion() s: SesionActual, @Param('id', ParseUUIDPipe) id: string, @Body() d: FirmarDto): Promise<DocumentosTitularDto> {
    return this.firmas.firmarEnCaja(s, id, d);
  }

  /** Para firmar en papel: registra quién imprimió qué versión y entrega el PDF sin firmar. */
  @Post('impresion')
  @HttpCode(200)
  @ApiProduces('application/pdf')
  async imprimir(@Sesion() s: SesionActual, @Param('id', ParseUUIDPipe) id: string, @Body() d: ImprimirFirmaDto, @Res({ passthrough: true }) res: Response): Promise<StreamableFile> {
    const { flujo, bytes } = await this.firmas.imprimir(s, id, d.documentoFirmaId);
    return entregar(res, bytes, flujo);
  }

  /**
   * Lo firmado con pluma, con los límites y errores de `POST /titulares/:id/documentos`. Vale si la versión se imprimió (409 `SIN_IMPRIMIR`) y ninguna
   * posterior exige firmar otra vez (409 `DOCUMENTO_NO_VIGENTE`). `reemplaza` corrige uno en papel: 403 `SIN_PERMISO` al cajero; 409
   * `DOCUMENTO_FIRMADO` si se firmó en pantalla; 409 `YA_FIRMADO` o `DOCUMENTO_CAMBIO`.
   */
  @Post('papel')
  @ApiConsumes('multipart/form-data')
  @ApiExtraModels(FirmaEnPapelDto)
  @ApiBody({
    schema: {
      allOf: [
        { $ref: getSchemaPath(FirmaEnPapelDto) },
        { type: 'object', properties: { archivo: { type: 'string', format: 'binary' }, fotos: { type: 'array', maxItems: MAX_FOTOS, items: { type: 'string', format: 'binary' } } } },
      ],
    },
  })
  @ApiOkResponse({ type: DocumentosTitularDto })
  @UseInterceptors(CupoSubidas, TitularFirma, FileFieldsInterceptor([{ name: 'archivo', maxCount: 1 }, { name: 'fotos', maxCount: MAX_FOTOS }], { storage: new RecepcionDocumentos(), limits: LIMITES_SUBIDA }))
  papel(@Sesion() s: SesionActual, @Param('id', ParseUUIDPipe) id: string, @Body() d: FirmaEnPapelDto, @UploadedFiles() archivos: Recibidos | undefined): Promise<DocumentosTitularDto> {
    return this.firmas.subirPapel(s, id, d, archivos ?? {});
  }
}

@Module({ imports: [DocumentosModule], controllers: [DocumentosFirmaController, FirmasController], providers: [DocumentosFirmaService, FirmasService, TitularFirma], exports: [FirmasService, DocumentosFirmaService] })
export class FirmasModule {}
