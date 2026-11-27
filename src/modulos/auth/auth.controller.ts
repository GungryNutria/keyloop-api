import { Body, Controller, Delete, Get, HttpCode, Inject, Post, Put, Req, Res } from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import type { Config } from '../../comun/config';
import { Permiso, Publico, Sesion, SinPrivada } from '../../comun/decoradores';
import { leerCookie, NOMBRE_COOKIE, SesionActual } from '../../comun/sesion';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { CONFIG } from '../../db/db.module';
import { CambiarContrasenaDto, ContrasenaCambiadaDto, ElegirPrivadaDto, LoginDto, SesionVistaDto } from './auth.dto';
import { AuthService } from './auth.service';

@Controller('sesion')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly contexto: ContextoSolicitud,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  @Post()
  @Publico()
  @HttpCode(200)
  @ApiOkResponse({ type: SesionVistaDto })
  async entrar(@Body() dto: LoginDto, @Res({ passthrough: true }) res: Response): Promise<SesionVistaDto> {
    const { token, vista } = await this.auth.entrar(dto.usuario, dto.contrasena);
    res.cookie(NOMBRE_COOKIE, token, {
      httpOnly: true,
      secure: true,
      sameSite: 'strict',
      path: '/',
      maxAge: this.config.sesionVidaMaximaHoras * 3_600_000,
    });
    return vista;
  }

  @Get()
  @SinPrivada()
  @ApiOkResponse({ type: SesionVistaDto })
  actual(@Sesion() sesion: SesionActual): Promise<SesionVistaDto> {
    return this.auth.vista(this.contexto.manager(), sesion);
  }

  @Put('privada')
  @SinPrivada()
  @Permiso('privada.elegir')
  @ApiOkResponse({ type: SesionVistaDto })
  async elegirPrivada(@Sesion() sesion: SesionActual, @Body() dto: ElegirPrivadaDto): Promise<SesionVistaDto> {
    return this.auth.vista(this.contexto.manager(), await this.auth.elegirPrivada(sesion, dto.privadaId));
  }

  /** Cambia la contraseña de quien tiene la sesión (cualquier rol, incluido el operador); cierra sus demás sesiones. */
  @Put('contrasena')
  @SinPrivada()
  @ApiOkResponse({ type: ContrasenaCambiadaDto })
  cambiarContrasena(@Sesion() sesion: SesionActual, @Body() dto: CambiarContrasenaDto): Promise<ContrasenaCambiadaDto> {
    return this.auth.cambiarContrasena(sesion, dto.actual, dto.nueva);
  }

  /** Salir nunca falla: cierra la sesión si existe y borra la cookie. */
  @Delete()
  @Publico()
  @HttpCode(204)
  async salir(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<void> {
    await this.auth.cerrar(leerCookie(req.headers.cookie, NOMBRE_COOKIE));
    res.clearCookie(NOMBRE_COOKIE, { httpOnly: true, secure: true, sameSite: 'strict', path: '/' });
  }
}
