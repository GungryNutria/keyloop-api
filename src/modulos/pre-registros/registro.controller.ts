import { Body, CallHandler, Controller, ExecutionContext, HttpCode, Injectable, Ip, NestInterceptor, Post, Req, UploadedFiles, UseInterceptors } from '@nestjs/common';
import { FileFieldsInterceptor } from '@nestjs/platform-express';
import { ApiBody, ApiConsumes, ApiExtraModels, ApiHeader, ApiOkResponse, getSchemaPath } from '@nestjs/swagger';
import type { Request } from 'express';
import type { Observable } from 'rxjs';
import { Publico, SinTransaccion } from '../../comun/decoradores';
import type { EnlaceRegistro } from '../../db/enlaces-pre-registro';
import { LIMITES_SUBIDA, LugaresSubida, MAX_FOTOS, RecepcionDocumentos, type Recibidos } from '../documentos/recepcion';
import { TextoFirmaDto } from '../firmas/firmas.dto';
import { DatosRegistroDto, EnlaceRegistroDto, FirmaRegistroDto, RegistroDto, SubirRegistroDto, VehiculosRegistroDto } from './registro.dto';
import { RegistroPublicoService } from './registro-publico.service';

type ConRegistro = Request & { registro: { enlace: EnlaceRegistro; token: string } };

/** El token, los topes y el lugar, en ese orden y antes de leer el archivo: un enlace que no sirve no ocupa lugar. Va antes que multer. */
@Injectable()
export class RegistroRecibe implements NestInterceptor {
  constructor(
    private readonly registro: RegistroPublicoService,
    private readonly lugares: LugaresSubida,
  ) {}

  intercept(ctx: ExecutionContext, siguiente: CallHandler): Promise<Observable<unknown>> {
    const req = ctx.switchToHttp().getRequest<ConRegistro>();
    const token = req.get('X-Registro-Token') ?? '';
    return this.registro.recibir(token, req.ip as string, (enlace) => {
      req.registro = { enlace, token };
      return this.lugares.recibir(req, siguiente, true);
    });
  }
}

/**
 * La página pública del pre-registro (spec 051): sin sesión ni cookies, con el token del QR en el cuerpo (en la subida, en la cabecera
 * `X-Registro-Token`). Vencido, usado, cancelado, reemplazado, tomado por la caja, mal escrito o inventado: siempre 410 `ENLACE_NO_VIGENTE`. 429
 * `DEMASIADOS_INTENTOS` (`detalles.reintentarEn`, en segundos). Solo JSON, menos la subida (415 `FORMATO_NO_ADMITIDO`). Ya terminado, guardar, subir y firmar
 * responden 409 `REGISTRO_TERMINADO`: hay que volver a llamar a `abrir`. Los topes del cuerpo y las cabeceras están en `app.ts`.
 */
@Controller('registro')
@Publico()
@SinTransaccion()
export class RegistroController {
  constructor(private readonly registro: RegistroPublicoService) {}

  /** Todo lo guardado y en qué paso va; terminado, con su código. */
  @Post('abrir')
  @HttpCode(200)
  @ApiOkResponse({ type: RegistroDto })
  abrir(@Body() d: EnlaceRegistroDto, @Ip() ip: string): Promise<RegistroDto> {
    return this.registro.abrir(d.token, ip);
  }

  /** Reemplaza todos los datos. 400 `VALIDACION` con `campos`. Si cambia el nombre después de firmar, hay que firmar otra vez. */
  @Post('datos')
  @HttpCode(200)
  @ApiOkResponse({ type: RegistroDto })
  datos(@Body() d: DatosRegistroDto, @Ip() ip: string): Promise<RegistroDto> {
    return this.registro.datos(d, ip);
  }

  /** Reemplaza la lista, de 0 a 10. */
  @Post('vehiculos')
  @HttpCode(200)
  @ApiOkResponse({ type: RegistroDto })
  vehiculos(@Body() d: VehiculosRegistroDto, @Ip() ip: string): Promise<RegistroDto> {
    return this.registro.vehiculos(d, ip);
  }

  /** El aviso de privacidad vigente, solo para leerlo antes de dar los datos. Se firma con `firma`. 409 `DOCUMENTO_NO_DISPONIBLE`. */
  @Post('aviso')
  @HttpCode(200)
  @ApiOkResponse({ type: TextoFirmaDto })
  aviso(@Body() d: EnlaceRegistroDto, @Ip() ip: string): Promise<TextoFirmaDto> {
    return this.registro.aviso(d.token, ip);
  }

  /**
   * Un código para firmar lo que falta en `/firma/texto` y `/firma/firmar`; cancela el anterior. Si `/firma/*` responde 410, se pide otro: el registro sigue.
   * 409 `REGISTRO_INCOMPLETO` (`detalles.paso`) si falta un paso anterior; 409 `NADA_POR_FIRMAR`; 429 a los 20 en 10 minutos.
   */
  @Post('firma')
  @HttpCode(200)
  @ApiOkResponse({ type: FirmaRegistroDto })
  firma(@Body() d: EnlaceRegistroDto, @Ip() ip: string): Promise<FirmaRegistroDto> {
    return this.registro.firma(d.token, ip);
  }

  /** Lo cierra y devuelve su código; repetirlo devuelve el mismo. 409 `REGISTRO_INCOMPLETO` con `detalles.paso`. */
  @Post('terminar')
  @HttpCode(200)
  @ApiOkResponse({ type: RegistroDto })
  terminar(@Body() d: EnlaceRegistroDto, @Ip() ip: string): Promise<RegistroDto> {
    return this.registro.terminar(d.token, ip);
  }

  /**
   * Un PDF (`archivo`, 10 MB) o de 1 a 20 `fotos`. Repetir el mismo archivo no lo sube otra vez. 400 `ARCHIVO_REQUERIDO` o `DEMASIADAS_FOTOS`; 409
   * `DOCUMENTO_YA_EXISTE`, `DOCUMENTO_CAMBIO` o `SUBIDAS_AGOTADAS` (15 por registro, con los reemplazados); 413 `ARCHIVO_DEMASIADO_GRANDE`; 422
   * `PDF_INVALIDO`, `PDF_CON_CONTRASENA`, `FOTO_INVALIDA` o `DOCUMENTO_NO_APLICA`; 429 `SUBIDAS_OCUPADAS` (hay una pública a la vez) o
   * `DEMASIADOS_INTENTOS` (30 en 10 minutos); 503 `ALMACEN_NO_DISPONIBLE`. A los 2 minutos sin terminar de llegar, se corta.
   */
  @Post('documentos')
  @HttpCode(200)
  @ApiHeader({ name: 'X-Registro-Token', required: true, description: 'El token del enlace. Se revisa antes de leer el archivo.' })
  @ApiConsumes('multipart/form-data')
  @ApiExtraModels(SubirRegistroDto)
  @ApiBody({
    schema: {
      allOf: [
        { $ref: getSchemaPath(SubirRegistroDto) },
        { type: 'object', properties: { archivo: { type: 'string', format: 'binary' }, fotos: { type: 'array', maxItems: MAX_FOTOS, items: { type: 'string', format: 'binary' } } } },
      ],
    },
  })
  @ApiOkResponse({ type: RegistroDto })
  @UseInterceptors(RegistroRecibe, FileFieldsInterceptor([{ name: 'archivo', maxCount: 1 }, { name: 'fotos', maxCount: MAX_FOTOS }], { storage: new RecepcionDocumentos(), limits: LIMITES_SUBIDA }))
  documentos(@Req() req: ConRegistro, @Ip() ip: string, @Body() d: SubirRegistroDto, @UploadedFiles() archivos: Recibidos | undefined): Promise<RegistroDto> {
    return this.registro.subir(req.registro.enlace, req.registro.token, ip, d, archivos ?? {});
  }
}
