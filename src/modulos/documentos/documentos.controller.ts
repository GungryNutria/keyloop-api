import { Body, Controller, Delete, Get, Module, Param, ParseUUIDPipe, Post, Res, StreamableFile, UploadedFiles, UseInterceptors } from '@nestjs/common';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import { ApiBody, ApiConsumes, ApiExtraModels, ApiOkResponse, ApiProduces, getSchemaPath } from '@nestjs/swagger';
import type { Response } from 'express';
import { ALMACEN_ARCHIVOS, type AlmacenArchivos, AlmacenMemoria, AlmacenS3 } from '../../comun/almacen-archivos';
import type { Config } from '../../comun/config';
import { Permiso, Sesion, SinTransaccion } from '../../comun/decoradores';
import type { SesionActual } from '../../comun/sesion';
import { CONFIG } from '../../db/db.module';
import { TEXTOS_FIRMA, textosFirma } from '../firmas/textos.provider';
import { BorradoDocumentos } from './borrado.job';
import { DocumentosTitularDto, EliminarDocumentoDto, EstadoBorradoDto, SubirDocumentoDto } from './documentos.dto';
import { DocumentosService } from './documentos.service';
import { GuardadoDocumentos } from './guardado';
import { CupoSubidas, LIMITES_SUBIDA, MAX_FOTOS, RecepcionDocumentos, type Recibidos, TitularRecibe } from './recepcion';

/** Los archivos del titular (spec 045). Sin el almacén configurado, la lista dice `habilitado: false` y lo demás responde 409 `DOCUMENTOS_APAGADOS`. */
@Controller('titulares/:id/documentos')
export class DocumentosTitularController {
  constructor(private readonly documentos: DocumentosService) {}

  /** Los tres roles ven qué hay y qué falta; no abre nada. */
  @Get()
  @Permiso('documento.subir')
  @ApiOkResponse({ type: DocumentosTitularDto })
  listar(@Param('id', ParseUUIDPipe) id: string): Promise<DocumentosTitularDto> {
    return this.documentos.listar(id);
  }

  /**
   * Los tres roles suben; reemplazar es de supervisor y administrador. Repetir el mismo archivo devuelve la lista sin duplicarlo.
   * 400 `ARCHIVO_REQUERIDO` o `DEMASIADAS_FOTOS`; 409 `DOCUMENTO_YA_EXISTE`, `DOCUMENTO_CAMBIO` o `TITULAR_EN_BAJA`; 413 `ARCHIVO_DEMASIADO_GRANDE`;
   * 422 `PDF_INVALIDO`, `PDF_CON_CONTRASENA`, `FOTO_INVALIDA` (`detalles.foto`: cuál) o `DOCUMENTO_NO_APLICA`; 429 `SUBIDAS_OCUPADAS`;
   * 503 `ALMACEN_NO_DISPONIBLE`.
   */
  @Post()
  @Permiso('documento.subir')
  @SinTransaccion()
  @ApiConsumes('multipart/form-data')
  @ApiExtraModels(SubirDocumentoDto)
  @ApiBody({
    schema: {
      allOf: [
        { $ref: getSchemaPath(SubirDocumentoDto) },
        { type: 'object', properties: { archivo: { type: 'string', format: 'binary' }, fotos: { type: 'array', maxItems: MAX_FOTOS, items: { type: 'string', format: 'binary' } } } },
      ],
    },
  })
  @ApiOkResponse({ type: DocumentosTitularDto })
  @UseInterceptors(
    CupoSubidas,
    TitularRecibe,
    FileFieldsInterceptor([{ name: 'archivo', maxCount: 1 }, { name: 'fotos', maxCount: MAX_FOTOS }], {
      storage: new RecepcionDocumentos(),
      limits: LIMITES_SUBIDA,
    }),
  )
  subir(@Sesion() s: SesionActual, @Param('id', ParseUUIDPipe) id: string, @Body() d: SubirDocumentoDto, @UploadedFiles() archivos: Recibidos | undefined): Promise<DocumentosTitularDto> {
    return this.documentos.subir(s, id, d, archivos ?? {});
  }
}

@Controller('documentos')
export class DocumentosController {
  constructor(
    private readonly documentos: DocumentosService,
    private readonly borrado: BorradoDocumentos,
  ) {}

  /** Cómo va el borrado programado, con su alerta. Solo el administrador. */
  @Get('borrado')
  @Permiso('config.administrar')
  @ApiOkResponse({ type: EstadoBorradoDto })
  estadoBorrado(): Promise<EstadoBorradoDto> {
    return this.borrado.estado();
  }

  /** Supervisor y administrador. La apertura queda en la bitácora antes de entregar el archivo. 503 `ALMACEN_NO_DISPONIBLE`. */
  @Get(':id/archivo')
  @Permiso('documento.abrir')
  @SinTransaccion()
  @ApiProduces('application/pdf')
  async archivo(@Sesion() s: SesionActual, @Param('id', ParseUUIDPipe) id: string, @Res({ passthrough: true }) res: Response): Promise<StreamableFile> {
    const { flujo, bytes } = await this.documentos.abrir(s, id);
    // Si quien lo pidió se va, se deja de leer del almacén.
    res.on('close', () => flujo.destroy());
    res.set({ 'Content-Type': 'application/pdf', 'Content-Length': String(bytes), 'Content-Disposition': 'inline; filename="documento.pdf"', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store' });
    return new StreamableFile(flujo);
  }

  /** Solo el administrador, con motivo. Lo firmado no se elimina: 409 `DOCUMENTO_FIRMADO`. */
  @Delete(':id')
  @Permiso('documento.eliminar')
  @ApiOkResponse({ type: DocumentosTitularDto })
  eliminar(@Param('id', ParseUUIDPipe) id: string, @Body() d: EliminarDocumentoDto): Promise<DocumentosTitularDto> {
    return this.documentos.eliminar(id, d.motivo);
  }
}

@Module({
  controllers: [DocumentosTitularController, DocumentosController],
  providers: [
    DocumentosService,
    CupoSubidas,
    TitularRecibe,
    GuardadoDocumentos,
    textosFirma,
    BorradoDocumentos,
    {
      provide: ALMACEN_ARCHIVOS,
      inject: [CONFIG],
      useFactory: ({ documentos }: Config): AlmacenArchivos | null => (documentos === null ? null : documentos === 'memoria' ? new AlmacenMemoria() : new AlmacenS3(documentos)),
    },
  ],
  exports: [DocumentosService, GuardadoDocumentos, CupoSubidas, ALMACEN_ARCHIVOS, TEXTOS_FIRMA],
})
export class DocumentosModule {}
