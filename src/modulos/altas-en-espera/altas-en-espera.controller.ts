import { Body, CallHandler, Controller, Delete, ExecutionContext, Get, Injectable, Module, NestInterceptor, Param, ParseUUIDPipe, Post, Put, UploadedFiles, UseInterceptors } from '@nestjs/common';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import { ApiBody, ApiConsumes, ApiCreatedResponse, ApiExtraModels, ApiOkResponse, getSchemaPath } from '@nestjs/swagger';
import type { Request } from 'express';
import type { Observable } from 'rxjs';
import { Permiso, Sesion, SinTransaccion } from '../../comun/decoradores';
import type { SesionActual } from '../../comun/sesion';
import { HORAS_ALTA_CAJA } from '../../core/documentos';
import { SubirDocumentoDto } from '../documentos/documentos.dto';
import { DocumentosModule } from '../documentos/documentos.controller';
import { CupoSubidas, exigirConectado, LIMITES_SUBIDA, MAX_FOTOS, RecepcionDocumentos, type Recibidos } from '../documentos/recepcion';
import { DocumentosAltaDto, PrepararAltaDto } from './altas-en-espera.dto';
import { AltasEnEsperaService } from './altas-en-espera.service';
import { PurgaAltasEnEspera } from './purga.job';

/** Revisa que la ancla sea de la privada, siga en espera y reciba documentos antes de leer el archivo. Va entre `CupoSubidas` y multer. */
@Injectable()
export class AltaRecibe implements NestInterceptor {
  constructor(private readonly altas: AltasEnEsperaService) {}

  async intercept(ctx: ExecutionContext, siguiente: CallHandler): Promise<Observable<unknown>> {
    const req = ctx.switchToHttp().getRequest<Request & { sesion: SesionActual }>();
    await this.altas.exigirQueReciba(req.sesion, await new ParseUUIDPipe().transform(req.params.altaId as string, { type: 'param' }));
    exigirConectado(req);
    return siguiente.handle();
  }
}

/**
 * Spec 050: los documentos y las firmas (`/altas-en-espera/:altaId/firmas` y `/enlaces-firma`, en `firmas`) del alta, antes del cobro. La web genera el `altaId` (uuid), lo guarda en el borrador del alta, prepara la ancla con
 * `PUT`, sube cada documento y lo manda en `documentosAlta` al dar de alta (`POST /titulares` o `alta.titular` de `POST /tickets`). Lo que no se
 * termine se borra a las 24 horas. Errores comunes: 404 `NO_ENCONTRADO`; 409 `ALTA_YA_REGISTRADA` (`detalles.titularId`); 410 `ALTA_VENCIDA` (hay que
 * empezar con otro `altaId`); 409 `DOCUMENTOS_APAGADOS` sin el almacén (entonces el alta no los exige).
 * Con el id de un pre-registro (spec 051), todas menos `PUT` (404: se guarda en `PUT /pre-registros/:id`) sirven igual a la sesión que lo tiene tomado; a las
 * demás, 409 `PRE_REGISTRO_PERDIDO`.
 */
@Controller('altas-en-espera')
export class AltasEnEsperaController {
  constructor(private readonly altas: AltasEnEsperaService) {}

  /** Crea la ancla o cambia sus datos (no alarga su vida): de `tipo` y `tenencia` sale qué documentos se piden. 404 si la unidad no es de la privada. */
  @Put(':altaId')
  @Permiso('titular.alta')
  @ApiOkResponse({ type: DocumentosAltaDto })
  preparar(@Param('altaId', ParseUUIDPipe) altaId: string, @Body() d: PrepararAltaDto): Promise<DocumentosAltaDto> {
    return this.altas.prepararEnCaja(altaId, d, HORAS_ALTA_CAJA);
  }

  /**
   * Lo subido y lo que falta, con la forma de la lista del titular. Mientras se firma en un celular, basta consultarla cada 3 a 5 segundos. Vencida
   * responde 200 con `vencida: true` y `vencidos` (lo que hay que volver a subir); `PUT` y la subida a esa ancla dan 410 `ALTA_VENCIDA`.
   */
  @Get(':altaId')
  @Permiso('titular.alta')
  @ApiOkResponse({ type: DocumentosAltaDto })
  ver(@Param('altaId', ParseUUIDPipe) altaId: string): Promise<DocumentosAltaDto> {
    return this.altas.vista(altaId);
  }

  /**
   * Como `POST /titulares/:id/documentos`, pero cualquiera de los tres roles reemplaza (mandando `reemplaza`) lo que se subió en esta alta. A cualquier
   * tipo se le reciben hasta 5 `adicional` con `descripcion`. 400 `ARCHIVO_REQUERIDO`, `DEMASIADAS_FOTOS` o `VALIDACION` (`descripcion`); 409
   * `DOCUMENTO_YA_EXISTE`, `DOCUMENTO_CAMBIO` o `ADICIONALES_COMPLETOS`; 413 `ARCHIVO_DEMASIADO_GRANDE`; 422 `PDF_INVALIDO`,
   * `PDF_CON_CONTRASENA`, `FOTO_INVALIDA` o `DOCUMENTO_NO_APLICA`; 429 `SUBIDAS_OCUPADAS`; 503 `ALMACEN_NO_DISPONIBLE`.
   */
  @Post(':altaId/documentos')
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
  @ApiCreatedResponse({ type: DocumentosAltaDto })
  @UseInterceptors(
    CupoSubidas,
    AltaRecibe,
    FileFieldsInterceptor([{ name: 'archivo', maxCount: 1 }, { name: 'fotos', maxCount: MAX_FOTOS }], {
      storage: new RecepcionDocumentos(),
      limits: LIMITES_SUBIDA,
    }),
  )
  subir(@Sesion() s: SesionActual, @Param('altaId', ParseUUIDPipe) altaId: string, @Body() d: SubirDocumentoDto, @UploadedFiles() archivos: Recibidos | undefined): Promise<DocumentosAltaDto> {
    return this.altas.subir(s, altaId, d, archivos ?? {});
  }

  /** Quita algo que se subió en esta alta (cualquiera de los tres roles), p. ej. un adicional que ya no va. 404 si no está en espera; 409 `DOCUMENTO_FIRMADO` si es una firma. */
  @Delete(':altaId/documentos/:documentoId')
  @Permiso('documento.subir')
  @ApiOkResponse({ type: DocumentosAltaDto })
  quitar(@Param('altaId', ParseUUIDPipe) altaId: string, @Param('documentoId', ParseUUIDPipe) documentoId: string): Promise<DocumentosAltaDto> {
    return this.altas.quitar(altaId, documentoId);
  }
}

@Module({
  imports: [DocumentosModule],
  controllers: [AltasEnEsperaController],
  providers: [AltasEnEsperaService, AltaRecibe, PurgaAltasEnEspera],
  exports: [AltasEnEsperaService],
})
export class AltasEnEsperaModule {}
