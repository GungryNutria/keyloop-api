import { Body, Controller, Get, HttpCode, Module, Param, ParseUUIDPipe, Post, Put, Res, StreamableFile, UploadedFiles, UseInterceptors } from '@nestjs/common';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import { ApiBody, ApiConsumes, ApiExtraModels, ApiOkResponse, ApiProduces, getSchemaPath } from '@nestjs/swagger';
import type { Response } from 'express';
import type { Readable } from 'node:stream';
import { Permiso, Sesion, SinTransaccion } from '../../comun/decoradores';
import type { SesionActual } from '../../comun/sesion';
import { DocumentosModule } from '../documentos/documentos.controller';
import { CupoSubidas, MaximoMb, RecepcionDocumentos, type Recibidos } from '../documentos/recepcion';
import { DocumentosFirmaService } from './documentos-firma.service';
import { DocumentoFirmaDto, GuardarCamposDto, PublicarDocumentoFirmaDto, SubirDocumentoFirmaDto, VistaPreviaFirmaDto } from './firmas.dto';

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

@Module({ imports: [DocumentosModule], controllers: [DocumentosFirmaController], providers: [DocumentosFirmaService] })
export class FirmasModule {}
