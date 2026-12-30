import {
  Body, Controller, Delete, Get, Headers, HttpCode, Module, Patch, Put, Query, Res, StreamableFile, UploadedFile, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBody, ApiConsumes, ApiOkResponse } from '@nestjs/swagger';
import type { Response } from 'express';
import { Permiso } from '../../comun/decoradores';
import { ErrorApi } from '../../comun/error-api';
import {
  AccesoPadresDto, AmbitoLogoDto, CajaInicialDto, CambiarAccesoPadresDto, ConfiguracionDto, ConsultaLogoDto, EditarConfiguracionDto, GuardarCajaInicialDto, ImpactoModalidadDto,
} from './configuracion.dto';
import { AccesoPadresService } from './acceso-padres.service';
import { CajaInicialService } from './caja-inicial.service';
import { ConfiguracionService } from './configuracion.service';
import { LogoService } from './logo.service';

@Controller('configuracion')
export class ConfiguracionController {
  constructor(
    private readonly configuracion: ConfiguracionService,
    private readonly logo: LogoService,
    private readonly accesoPadres: AccesoPadresService,
    private readonly cajaInicial: CajaInicialService,
  ) {}

  @Get()
  @Permiso('ticket.cobrar')
  @ApiOkResponse({ type: ConfiguracionDto })
  leer(): Promise<ConfiguracionDto> {
    return this.configuracion.leer();
  }

  @Patch()
  @Permiso('config.administrar')
  @ApiOkResponse({ type: ConfiguracionDto })
  cambiar(@Body() dto: EditarConfiguracionDto): Promise<ConfiguracionDto> {
    return this.configuracion.cambiar(dto);
  }

  /** Spec 008 (P-13): antes de activar el cobro por casa, cuántas casas tienen TAGs con pagados distintos. No escribe nada. */
  @Get('modalidad/impacto')
  @Permiso('config.administrar')
  @ApiOkResponse({ type: ImpactoModalidadDto })
  impactoModalidad(): Promise<ImpactoModalidadDto> {
    return this.configuracion.impactoModalidad();
  }

  /** Spec 028: si el acceso de los padres de familia está suspendido, desde cuándo y si falta generar la carga. Lo leen los tres roles. */
  @Get('acceso-padres')
  @Permiso('ticket.cobrar')
  @ApiOkResponse({ type: AccesoPadresDto })
  leerAccesoPadres(): Promise<AccesoPadresDto> {
    return this.accesoPadres.leer();
  }

  /** Suspende o reabre el acceso de los padres (solo el administrador); repetir el mismo valor no cambia nada. Se aplica en la pluma con la siguiente carga. */
  @Put('acceso-padres')
  @Permiso('config.administrar')
  @ApiOkResponse({ type: AccesoPadresDto })
  cambiarAccesoPadres(@Body() dto: CambiarAccesoPadresDto): Promise<AccesoPadresDto> {
    return this.accesoPadres.cambiar(dto.suspendido);
  }

  /** SCRUM-82: el dinero con el que empieza la caja y lo que se ha movido en efectivo desde ese día. */
  @Get('caja-inicial')
  @Permiso('config.administrar')
  @ApiOkResponse({ type: CajaInicialDto })
  leerCajaInicial(): Promise<CajaInicialDto> {
    return this.cajaInicial.leer();
  }

  /**
   * Guarda lo que hay ahora en la caja, contado por piezas ($0 es válido). Se puede volver a contar hasta el primer corte: después, 409 `CAJA_EN_USO`.
   * 409 `CIFRAS_CAMBIARON` si `versionVista`, `fechaVista` o `netoVistoCentavos` ya no son los de ahora: consulta otra vez y conserva lo contado.
   * 422 `DESGLOSE_INVALIDO` o `DESGLOSE_NO_COINCIDE`. Repetir una petición cuya respuesta se perdió devuelve lo guardado, sin escribir.
   */
  @Put('caja-inicial')
  @Permiso('config.administrar')
  @ApiOkResponse({ type: CajaInicialDto })
  guardarCajaInicial(@Body() dto: GuardarCajaInicialDto): Promise<CajaInicialDto> {
    return this.cajaInicial.guardar(dto);
  }

  /** Logo (PNG, JPEG o WebP, máximo 1 MB y 2000 × 2000 px) de la empresa o de la privada activa. */
  @Put('logo')
  @HttpCode(204)
  @Permiso('config.administrar')
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', required: ['archivo'], properties: { archivo: { type: 'string', format: 'binary' } } } })
  @UseInterceptors(FileInterceptor('archivo', { limits: { fileSize: 5_242_880, files: 1 } }))
  async subir(@Query() q: AmbitoLogoDto, @UploadedFile() archivo: { buffer: Buffer } | undefined): Promise<void> {
    await this.logo.guardar(q.ambito, archivo?.buffer);
  }

  /** El logo ya resuelto de la privada activa (el suyo o el de la empresa); 404 si no hay ninguno. */
  @Get('logo')
  @Permiso('ticket.cobrar')
  async ver(
    @Query() q: ConsultaLogoDto,
    @Headers('if-none-match') etagCliente: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile | void> {
    const logo = await this.logo.resolver(q.variante);
    if (!logo) throw new ErrorApi(404, 'NO_ENCONTRADO', 'La privada no tiene logo.');
    res.set({ ETag: logo.etag, 'Cache-Control': 'private, no-cache', 'Content-Type': 'image/png' });
    if (etagCliente === logo.etag) {
      res.status(304);
      return;
    }
    return new StreamableFile(logo.datos);
  }

  @Delete('logo')
  @HttpCode(204)
  @Permiso('config.administrar')
  async quitar(@Query() q: AmbitoLogoDto): Promise<void> {
    await this.logo.quitar(q.ambito);
  }
}

@Module({ controllers: [ConfiguracionController], providers: [ConfiguracionService, LogoService, AccesoPadresService, CajaInicialService], exports: [ConfiguracionService, LogoService] })
export class ConfiguracionModule {}
