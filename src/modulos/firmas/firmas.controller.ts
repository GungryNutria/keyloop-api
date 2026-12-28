import { Body, CallHandler, Controller, ExecutionContext, Get, HttpCode, Injectable, Module, NestInterceptor, Param, ParseEnumPipe, ParseUUIDPipe, Post, Res, StreamableFile, UploadedFiles, UseInterceptors } from '@nestjs/common';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import { ApiBody, ApiConsumes, ApiExtraModels, ApiOkResponse, ApiParam, ApiProduces, getSchemaPath } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import type { Observable } from 'rxjs';
import { Permiso, Sesion, SinTransaccion } from '../../comun/decoradores';
import type { SesionActual } from '../../comun/sesion';
import { CLASES_FIRMA, type ClaseFirma } from '../../core/textos-firma';
import { ConfiguracionModule } from '../configuracion/configuracion.controller';
import { DocumentosModule } from '../documentos/documentos.controller';
import { DocumentosTitularDto } from '../documentos/documentos.dto';
import { CupoSubidas, LIMITES_SUBIDA, MAX_FOTOS, RecepcionDocumentos, type Recibidos } from '../documentos/recepcion';
import { EnlacesFirmaController, FirmaCelularController } from './enlaces.controller';
import { EnlacesFirmaService } from './enlaces.service';
import { FirmaEnPapelDto, FirmarDto, ImprimirFirmaDto, TextoFirmaCajaDto } from './firmas.dto';
import { FirmasService } from './firmas.service';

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
 * Leer y firmar el aviso de privacidad y el reglamento (spec 045, G3b): los tres roles. Todas responden 404 si el titular no es de la privada, 409
 * `TITULAR_EN_BAJA` o `DOCUMENTOS_APAGADOS` y 422 `DOCUMENTO_NO_APLICA`. Leer, firmar e imprimir, además, 409 `DOCUMENTO_NO_DISPONIBLE` (sin versión vigente)
 * y `FALTAN_DATOS_PRIVADA` (`detalles.faltan`: los campos de la configuración que hay que capturar). Las que guardan devuelven la lista del titular.
 */
@Controller('titulares/:id/firmas')
@Permiso('documento.firmar')
export class FirmasController {
  constructor(private readonly firmas: FirmasService) {}

  /** El texto vigente para esta persona, ya con los datos de su privada, y el nombre y domicilio que irán impresos. */
  @Get(':clase/texto')
  @ApiParam({ name: 'clase', enum: CLASES_FIRMA })
  @ApiOkResponse({ type: TextoFirmaCajaDto })
  texto(@Sesion() s: SesionActual, @Param('id', ParseUUIDPipe) id: string, @Param('clase', new ParseEnumPipe(CLASES_FIRMA)) clase: ClaseFirma): Promise<TextoFirmaCajaDto> {
    return this.firmas.texto({ privadaId: s.privadaActivaId as string, usuarioId: s.usuarioId }, id, clase);
  }

  /**
   * En pantalla. Repetir el mismo envío no firma otra vez. 409 `DOCUMENTO_NO_VIGENTE` (`detalles.version`), `DATOS_CAMBIARON` (lo que se mostró ya no es lo
   * de ahora: hay que abrirlo otra vez) o `YA_FIRMADO`; 422 `TRAZO_INVALIDO` o `LECTURA_INCOMPLETA`; 503 `ALMACEN_NO_DISPONIBLE`, sin firma.
   */
  @Post()
  @SinTransaccion()
  @ApiOkResponse({ type: DocumentosTitularDto })
  firmar(@Sesion() s: SesionActual, @Param('id', ParseUUIDPipe) id: string, @Body() d: FirmarDto): Promise<DocumentosTitularDto> {
    return this.firmas.firmarEnCaja(s, id, d);
  }

  /** Para firmar en papel: registra quién imprimió qué texto y entrega el PDF sin firmar. La lista del titular trae el `impreso.id` para subirlo. */
  @Post('impresion')
  @HttpCode(200)
  @SinTransaccion()
  @ApiProduces('application/pdf')
  async imprimir(@Sesion() s: SesionActual, @Param('id', ParseUUIDPipe) id: string, @Body() d: ImprimirFirmaDto, @Res({ passthrough: true }) res: Response): Promise<StreamableFile> {
    const pdf = await this.firmas.imprimir(s, id, d.clase);
    res.set({ 'Content-Type': 'application/pdf', 'Content-Length': String(pdf.length), 'Content-Disposition': 'inline; filename="documento.pdf"', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, no-store' });
    return new StreamableFile(pdf);
  }

  /**
   * Lo firmado con pluma, con los límites y errores de `POST /titulares/:id/documentos`. 409 `SIN_IMPRIMIR`; 409 `DOCUMENTO_NO_VIGENTE` si una versión posterior
   * exige firmar otra vez. `reemplaza` corrige uno en papel: 403 `SIN_PERMISO` al cajero; 409 `DOCUMENTO_FIRMADO` si se firmó en pantalla; 409 `YA_FIRMADO`
   * o `DOCUMENTO_CAMBIO`.
   */
  @Post('papel')
  @SinTransaccion()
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

@Module({ imports: [DocumentosModule, ConfiguracionModule], controllers: [FirmasController, EnlacesFirmaController, FirmaCelularController], providers: [FirmasService, TitularFirma, EnlacesFirmaService], exports: [FirmasService] })
export class FirmasModule {}
