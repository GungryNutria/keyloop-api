import { Body, Controller, Delete, Get, Header, HttpCode, Inject, Ip, Post, Put, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import type { Config } from '../../comun/config';
import type { DocumentosLegales } from '../../comun/documentos-legales';
import { Publico, Residente, SesionDeResidente, SinAviso, SinTitular, SinTransaccion } from '../../comun/decoradores';
import { NOMBRE_COOKIE_RESIDENTE, SesionResidente, tokenResidente } from '../../comun/sesion';
import type { Canal } from '../../db/acceso-residente';
import { CONFIG } from '../../db/db.module';
import {
  AvisoPrivacidadDto, CelularDto, CodigoEnviadoDto, CrearContrasenaDto, CrearCuentaDto, DocumentosLegalesDto, ElegirTitularDto, EntrarResidenteDto, SesionResidenteDto, SiguientePasoDto, SolicitarCodigoDto, TerminosCondicionesDto, VerificacionDto,
  VerificarCodigoDto, YoDto,
} from './acceso-residente.dto';
import { AccesoResidenteService, SesionConToken } from './acceso-residente.service';
import { DOCUMENTOS_LEGALES } from './documentos-legales.provider';

const OPCIONES_COOKIE = { httpOnly: true, secure: true, sameSite: 'strict', path: '/' } as const;

/**
 * Entrada y sesión de residentes (spec 002 y 020). Todo `/api/v1/residente/*` responde 404 si RESIDENTES_HABILITADO es
 * falso. La app (sin `Origin`) recibe el token en el cuerpo y lo manda como `Authorization: Bearer`; la web (con `Origin`
 * igual a APP_ORIGEN) lo recibe en la cookie HttpOnly `__Host-keyloop-residente`, que vence (T-4). Nunca la cookie del panel.
 */
@Controller('residente')
@Residente()
export class AccesoResidenteController {
  constructor(
    private readonly acceso: AccesoResidenteService,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(DOCUMENTOS_LEGALES) private readonly legales: DocumentosLegales,
  ) {}

  /** La web es la petición con `Origin` igual a APP_ORIGEN; sin `Origin` (la app) sigue el Bearer de siempre. */
  private canal(req: Request): Canal {
    return req.headers.origin === this.config.appOrigen ? 'web' : 'app';
  }

  /** En la web el token va solo en la cookie (HttpOnly, nunca al JavaScript); en la app, en el cuerpo. */
  private responder(s: SesionConToken, canal: Canal, res: Response): SesionResidenteDto {
    if (canal === 'app') return s;
    res.cookie(NOMBRE_COOKIE_RESIDENTE, s.token, { ...OPCIONES_COOKIE, maxAge: this.config.residenteSesion.vidaMaximaDias * 86_400_000 });
    return { ...s, token: undefined };
  }

  /**
   * Spec 055 (R-2): el aviso de privacidad y los términos y condiciones vigentes, con su texto, para leerlos también antes de tener cuenta. La
   * app los muestra de aquí y nunca los copia: así acepta exactamente la versión que recibió. `no-cache`: se
   * revalida siempre con el ETag, para no mostrar una versión que ya no es la vigente.
   */
  @Get('documentos')
  @Publico()
  @Header('Cache-Control', 'no-cache')
  @ApiOkResponse({ type: DocumentosLegalesDto })
  documentos(): DocumentosLegalesDto {
    return this.legales;
  }

  @Post('acceso/celular')
  @Publico()
  @HttpCode(200)
  @ApiOkResponse({ type: SiguientePasoDto })
  celular(@Body() d: CelularDto, @Ip() ip: string): Promise<SiguientePasoDto> {
    return this.acceso.consultarCelular(d.celular, ip);
  }

  @Post('acceso/codigo')
  @Publico()
  @HttpCode(200)
  @ApiOkResponse({ type: CodigoEnviadoDto })
  codigo(@Body() d: SolicitarCodigoDto, @Ip() ip: string): Promise<CodigoEnviadoDto> {
    return this.acceso.solicitarCodigo(d.celular, d.proposito, ip);
  }

  @Post('acceso/verificar')
  @Publico()
  @HttpCode(200)
  @ApiOkResponse({ type: VerificacionDto })
  verificar(@Body() d: VerificarCodigoDto): Promise<VerificacionDto> {
    return this.acceso.verificar(d.celular, d.proposito, d.codigo);
  }

  @Post('acceso/contrasena')
  @Publico()
  @HttpCode(200)
  @ApiOkResponse({ type: SesionResidenteDto })
  async contrasena(@Body() d: CrearContrasenaDto, @Ip() ip: string, @Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<SesionResidenteDto> {
    const canal = this.canal(req);
    return this.responder(await this.acceso.crearContrasena(d, ip, canal), canal, res);
  }

  /**
   * Spec 031: primera vez sin código de verificación; existe solo con `CODIGO_MODO=ninguno` (en los demás modos y con el portal apagado, 404).
   * Crea la cuenta y abre la sesión. Exige y guarda, en la misma transacción que la cuenta, el aviso de privacidad y los términos y
   * condiciones vigentes (spec 025, T-5; mismo contrato y errores que `acceso/contrasena` al activar). 400 `VALIDACION` (contraseña, o
   * aviso o términos sin aceptar), 409 `AVISO_DESACTUALIZADO`, 409 `TERMINOS_DESACTUALIZADOS`, 409 `CUENTA_YA_EXISTE` (nunca cambia la
   * contraseña de una cuenta existente), 401 `SIN_TITULARES`, 429 `DEMASIADOS_INTENTOS`.
   */
  @Post('acceso/crear')
  @Publico()
  @HttpCode(200)
  @ApiOkResponse({ type: SesionResidenteDto })
  async crear(@Body() d: CrearCuentaDto, @Ip() ip: string, @Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<SesionResidenteDto> {
    const canal = this.canal(req);
    return this.responder(await this.acceso.crearCuenta(d, ip, canal), canal, res);
  }

  @Post('sesion')
  @Publico()
  @HttpCode(200)
  @ApiOkResponse({ type: SesionResidenteDto })
  async entrar(@Body() d: EntrarResidenteDto, @Ip() ip: string, @Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<SesionResidenteDto> {
    const canal = this.canal(req);
    return this.responder(await this.acceso.entrar(d, ip, canal), canal, res);
  }

  /** Salir nunca falla: sin token o con uno inválido también responde 204. Cierra el Bearer o la cookie y borra la cookie. */
  @Delete('sesion')
  @Publico()
  @HttpCode(204)
  @ApiBearerAuth()
  async salir(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<void> {
    await this.acceso.salir(tokenResidente(req.headers)?.token);
    res.clearCookie(NOMBRE_COOKIE_RESIDENTE, OPCIONES_COOKIE);
  }

  @Get('yo')
  @SinTitular()
  @SinAviso()
  @ApiBearerAuth()
  @ApiOkResponse({ type: YoDto })
  yo(@SesionDeResidente() s: SesionResidente): YoDto {
    return this.acceso.yo(s);
  }

  /** Spec 023 (R-4): acepta la versión vigente del aviso de privacidad. Idempotente; 409 `AVISO_DESACTUALIZADO` si no es la vigente. */
  @Post('aviso-privacidad')
  @SinTitular()
  @SinAviso()
  @SinTransaccion()
  @HttpCode(200)
  @ApiBearerAuth()
  @ApiOkResponse({ type: YoDto })
  aceptarAviso(@SesionDeResidente() s: SesionResidente, @Body() d: AvisoPrivacidadDto, @Ip() ip: string): Promise<YoDto> {
    return this.acceso.aceptarAvisoPrivacidad(s, d, ip);
  }

  /**
   * Spec 025 (T-5): acepta la versión vigente de los términos y condiciones del portal. Idempotente; 409 `TERMINOS_DESACTUALIZADOS` si no
   * es la vigente. Sirve sin haber aceptado el aviso (`@SinAviso()`): la pantalla combinada acepta los dos, uno tras otro.
   * `@SinTransaccion()` por lo mismo que `aviso-privacidad`: el servicio pide su conexión por `AccesoResidenteDb`.
   */
  @Post('terminos')
  @SinTitular()
  @SinAviso()
  @SinTransaccion()
  @HttpCode(200)
  @ApiBearerAuth()
  @ApiOkResponse({ type: YoDto })
  aceptarTerminos(@SesionDeResidente() s: SesionResidente, @Body() d: TerminosCondicionesDto, @Ip() ip: string): Promise<YoDto> {
    return this.acceso.aceptarTerminos(s, d, ip);
  }

  @Put('sesion/titular')
  @SinTitular()
  @SinTransaccion()
  @ApiBearerAuth()
  @ApiOkResponse({ type: YoDto })
  elegirTitular(@SesionDeResidente() s: SesionResidente, @Body() d: ElegirTitularDto): Promise<YoDto> {
    return this.acceso.elegirTitular(s, d.titularId);
  }
}
