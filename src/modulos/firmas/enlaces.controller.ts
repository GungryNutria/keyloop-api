import { Body, Controller, Delete, Header, Headers, HttpCode, Ip, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse } from '@nestjs/swagger';
import { Permiso, Publico, SinTransaccion } from '../../comun/decoradores';
import { EnlacesFirmaService } from './enlaces.service';
import { AbrirEnCelularDto, EnlaceCreadoDto, FirmaCelularDto, FirmarEnCelularDto, LeerEnCelularDto, TextoFirmaDto } from './firmas.dto';

@Controller('titulares/:id/enlaces-firma')
@Permiso('documento.firmar')
export class EnlacesFirmaController {
  constructor(private readonly enlaces: EnlacesFirmaService) {}

  /**
   * Un código para firmar en el celular todo lo que falta (spec 045, G5): los tres roles. Dura 30 minutos y cancela el anterior de esa persona. El
   * `token` sale solo aquí: va en el QR como `/firma#<token>`, nunca en la ruta ni en la consulta. El avance se ve en `GET /titulares/:id/documentos`.
   * 409 `NADA_POR_FIRMAR`, `TITULAR_EN_BAJA` o `DOCUMENTOS_APAGADOS`; 422 `DOCUMENTO_NO_APLICA`.
   */
  @Post()
  @Header('Cache-Control', 'no-store')
  @ApiCreatedResponse({ type: EnlaceCreadoDto })
  crear(@Param('id', ParseUUIDPipe) id: string): Promise<EnlaceCreadoDto> {
    return this.enlaces.crear({ titularId: id });
  }

  /** Cancela el código sin crear otro. Si no hay ninguno vivo también responde 204. */
  @Delete()
  @HttpCode(204)
  cancelar(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.enlaces.cancelar({ titularId: id });
  }
}

/** El código del celular en un alta que todavía no se registra (spec 050, F2). */
@Controller('altas-en-espera/:altaId/enlaces-firma')
@Permiso('documento.firmar')
export class EnlacesFirmaAltaController {
  constructor(private readonly enlaces: EnlacesFirmaService) {}

  /**
   * Como `POST /titulares/:id/enlaces-firma`: dura 30 minutos, o menos si el alta vence antes, y cancela el anterior de esa alta. Deja de servir al
   * registrarla. El avance se ve en `GET /altas-en-espera/:altaId`. 409 `NADA_POR_FIRMAR`, `ALTA_YA_REGISTRADA` o `DOCUMENTOS_APAGADOS`; 410
   * `ALTA_VENCIDA`; 422 `DOCUMENTO_NO_APLICA` o `DATOS_INCOMPLETOS`.
   */
  @Post()
  @Header('Cache-Control', 'no-store')
  @ApiCreatedResponse({ type: EnlaceCreadoDto })
  crear(@Param('altaId', ParseUUIDPipe) altaId: string): Promise<EnlaceCreadoDto> {
    return this.enlaces.crear({ altaId });
  }

  /** Cancela el código sin crear otro. Si no hay ninguno vivo también responde 204. */
  @Delete()
  @HttpCode(204)
  cancelar(@Param('altaId', ParseUUIDPipe) altaId: string): Promise<void> {
    return this.enlaces.cancelar({ altaId });
  }
}

/**
 * La página pública de firma (spec 045, G5): sin sesión ni cookies y con el código en el cuerpo. Vencido, usado, cancelado o inventado: siempre 410
 * `ENLACE_NO_VIGENTE`. 429 `DEMASIADOS_INTENTOS` (`detalles.reintentarEn`, en segundos). Solo JSON (415 `FORMATO_NO_ADMITIDO`). El tope del cuerpo y las
 * cabeceras están en `app.ts`.
 */
@Controller('firma')
@Publico()
@SinTransaccion()
export class FirmaCelularController {
  constructor(private readonly enlaces: EnlacesFirmaService) {}

  /** Para quién es y qué falta. */
  @Post('abrir')
  @HttpCode(200)
  @ApiOkResponse({ type: FirmaCelularDto })
  abrir(@Body() d: AbrirEnCelularDto, @Ip() ip: string): Promise<FirmaCelularDto> {
    return this.enlaces.abrir(d.token, ip);
  }

  /** El texto a leer. Hay que pedirlo antes de firmar. 409 `DOCUMENTO_NO_DISPONIBLE`: vuelve a abrir. */
  @Post('texto')
  @HttpCode(200)
  @ApiOkResponse({ type: TextoFirmaDto })
  texto(@Body() d: LeerEnCelularDto, @Ip() ip: string): Promise<TextoFirmaDto> {
    return this.enlaces.texto(d.token, d.clase, ip);
  }

  /**
   * Devuelve lo que falta; sin `documentos`, terminó. Repetir el mismo envío no firma otra vez. 409 `DATOS_CAMBIARON`, `DOCUMENTO_NO_VIGENTE`,
   * `DOCUMENTO_NO_DISPONIBLE` o `YA_FIRMADO`: vuelve a abrir y a leer. Con `mostrado`
   * (lo que estaba en pantalla), `DATOS_CAMBIARON` también si el nombre o la casa ya no son esos. 422 `TRAZO_INVALIDO` o `LECTURA_INCOMPLETA`; 503 `ALMACEN_NO_DISPONIBLE`.
   */
  @Post('firmar')
  @HttpCode(200)
  @ApiOkResponse({ type: FirmaCelularDto })
  firmar(@Body() d: FirmarEnCelularDto, @Ip() ip: string, @Headers('user-agent') navegador: string | undefined): Promise<FirmaCelularDto> {
    return this.enlaces.firmar(d, ip, navegador);
  }
}
