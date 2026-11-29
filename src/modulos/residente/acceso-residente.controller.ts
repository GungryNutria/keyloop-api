import { Body, Controller, Delete, Get, HttpCode, Ip, Post, Put, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse } from '@nestjs/swagger';
import type { Request } from 'express';
import { Publico, Residente, SesionDeResidente, SinTitular } from '../../comun/decoradores';
import { leerBearer, SesionResidente } from '../../comun/sesion';
import {
  CodigoEnviadoDto, CorreoDto, CrearContrasenaDto, ElegirTitularDto, EntrarResidenteDto, SesionResidenteDto, SiguientePasoDto, SolicitarCodigoDto, VerificacionDto, VerificarCodigoDto, YoDto,
} from './acceso-residente.dto';
import { AccesoResidenteService } from './acceso-residente.service';

/**
 * Entrada y sesión de la app de residentes (spec 002). Todo `/api/v1/residente/*` responde 404 si
 * RESIDENTES_HABILITADO es falso y usa `Authorization: Bearer`, nunca la cookie del panel.
 */
@Controller('residente')
@Residente()
export class AccesoResidenteController {
  constructor(private readonly acceso: AccesoResidenteService) {}

  @Post('acceso/correo')
  @Publico()
  @HttpCode(200)
  @ApiOkResponse({ type: SiguientePasoDto })
  correo(@Body() d: CorreoDto, @Ip() ip: string): Promise<SiguientePasoDto> {
    return this.acceso.consultarCorreo(d.correo, ip);
  }

  @Post('acceso/codigo')
  @Publico()
  @HttpCode(200)
  @ApiOkResponse({ type: CodigoEnviadoDto })
  codigo(@Body() d: SolicitarCodigoDto, @Ip() ip: string): Promise<CodigoEnviadoDto> {
    return this.acceso.solicitarCodigo(d.correo, d.proposito, ip);
  }

  @Post('acceso/verificar')
  @Publico()
  @HttpCode(200)
  @ApiOkResponse({ type: VerificacionDto })
  verificar(@Body() d: VerificarCodigoDto): Promise<VerificacionDto> {
    return this.acceso.verificar(d.correo, d.proposito, d.codigo);
  }

  @Post('acceso/contrasena')
  @Publico()
  @HttpCode(200)
  @ApiOkResponse({ type: SesionResidenteDto })
  contrasena(@Body() d: CrearContrasenaDto, @Ip() ip: string): Promise<SesionResidenteDto> {
    return this.acceso.crearContrasena(d, ip);
  }

  @Post('sesion')
  @Publico()
  @HttpCode(200)
  @ApiOkResponse({ type: SesionResidenteDto })
  entrar(@Body() d: EntrarResidenteDto, @Ip() ip: string): Promise<SesionResidenteDto> {
    return this.acceso.entrar(d, ip);
  }

  /** Salir nunca falla: sin token o con uno inválido también responde 204. */
  @Delete('sesion')
  @Publico()
  @HttpCode(204)
  @ApiBearerAuth()
  async salir(@Req() req: Request): Promise<void> {
    await this.acceso.salir(leerBearer(req.headers.authorization));
  }

  @Get('yo')
  @SinTitular()
  @ApiBearerAuth()
  @ApiOkResponse({ type: YoDto })
  yo(@SesionDeResidente() s: SesionResidente): YoDto {
    return this.acceso.yo(s);
  }

  @Put('sesion/titular')
  @SinTitular()
  @ApiBearerAuth()
  @ApiOkResponse({ type: YoDto })
  elegirTitular(@SesionDeResidente() s: SesionResidente, @Body() d: ElegirTitularDto): Promise<YoDto> {
    return this.acceso.elegirTitular(s, d.titularId);
  }
}
