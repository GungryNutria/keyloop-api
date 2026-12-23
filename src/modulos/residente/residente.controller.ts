import { Body, Controller, Get, Headers, HttpCode, Param, ParseUUIDPipe, Post, Put, Res, StreamableFile } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse } from '@nestjs/swagger';
import type { Response } from 'express';
import { Residente, SesionDeResidente, SinAviso, SinTitular, SinTransaccion } from '../../comun/decoradores';
import { ErrorApi } from '../../comun/error-api';
import type { SesionResidente } from '../../comun/sesion';
import { AccesoResidenteService } from './acceso-residente.service';
import { CambiarContrasenaResidenteDto } from './acceso-residente.dto';
import { AvisosResidenteDto, CambiarAvisosResidenteDto, CompletarResidenteDto, CompletarVehiculoResidenteDto, EliminarCuentaDto, InicioDto, PerfilResidenteDto, TagDetalleResidenteDto, VehiculoResidenteDto } from './residente.dto';
import { ResidenteService } from './residente.service';

/** Datos del titular elegido (spec 002). `Authorization: Bearer` (app) o la cookie del residente (web, spec 020); ver `AccesoResidenteController` para la entrada. */
@Controller('residente')
@Residente()
@ApiBearerAuth()
export class ResidenteController {
  constructor(
    private readonly residente: ResidenteService,
    private readonly acceso: AccesoResidenteService,
  ) {}

  @Get('inicio')
  @ApiOkResponse({ type: InicioDto })
  inicio(): Promise<InicioDto> {
    return this.residente.inicio();
  }

  @Get('tags/:id')
  @ApiOkResponse({ type: TagDetalleResidenteDto })
  tag(@Param('id', ParseUUIDPipe) id: string): Promise<TagDetalleResidenteDto> {
    return this.residente.tag(id);
  }

  @Get('vehiculos')
  @ApiOkResponse({ type: [VehiculoResidenteDto] })
  vehiculos(): Promise<VehiculoResidenteDto[]> {
    return this.residente.vehiculos();
  }

  @Get('perfil')
  @ApiOkResponse({ type: PerfilResidenteDto })
  perfil(): Promise<PerfilResidenteDto> {
    return this.residente.perfil();
  }

  /** Spec 021 (AC-15): avisos de pago por WhatsApp. */
  @Get('avisos')
  @ApiOkResponse({ type: AvisosResidenteDto })
  avisos(): Promise<AvisosResidenteDto> {
    return this.residente.avisos();
  }

  /** Spec 021 (AC-15): acepta o retira los avisos; 422 `SIN_CELULAR` si no tiene un celular real. */
  @Put('avisos')
  @ApiOkResponse({ type: AvisosResidenteDto })
  cambiarAvisos(@Body() d: CambiarAvisosResidenteDto): Promise<AvisosResidenteDto> {
    return this.residente.cambiarAvisos(d.acepta);
  }

  /** El logo de la privada (PNG); 404 si no hay. */
  @Get('logo')
  async logo(@Headers('if-none-match') etagCliente: string | undefined, @Res({ passthrough: true }) res: Response): Promise<StreamableFile | void> {
    const logo = await this.residente.logo();
    if (!logo) throw new ErrorApi(404, 'NO_ENCONTRADO', 'La privada no tiene logo.');
    res.set({ ETag: logo.etag, 'Cache-Control': 'private, no-cache', 'Content-Type': 'image/png' });
    if (etagCliente === logo.etag) {
      res.status(304);
      return;
    }
    return logo.archivo;
  }

  @Post('completar')
  @HttpCode(200)
  @ApiOkResponse({ type: PerfilResidenteDto })
  completar(@Body() d: CompletarResidenteDto): Promise<PerfilResidenteDto> {
    return this.residente.completar(d);
  }

  @Post('vehiculos/:id/completar')
  @HttpCode(200)
  @ApiOkResponse({ type: VehiculoResidenteDto })
  completarVehiculo(@Param('id', ParseUUIDPipe) id: string, @Body() d: CompletarVehiculoResidenteDto): Promise<VehiculoResidenteDto> {
    return this.residente.completarVehiculo(id, d);
  }

  /**
   * Spec 031 (todos los modos): cambia la contraseña con la actual. 401 `CONTRASENA_INCORRECTA` si la actual no es (5 fallos en 15 minutos: 429
   * `DEMASIADOS_INTENTOS`), 400 `VALIDACION` con `campos[].campo = 'nueva'` si la nueva no cumple (8 a 128 caracteres y un dígito; no cuenta intento),
   * 409 `CONTRASENA_CAMBIADA` si la contraseña cambió entre la comprobación y el cambio. La sesión de la petición sigue; las demás se cierran.
   * `@SinTransaccion()`: el servicio pide sus conexiones por `AccesoResidenteDb`; dentro de la transacción del interceptor retendría una y pediría otra mientras corre argon2.
   */
  @Post('cuenta/contrasena')
  @SinTitular()
  @SinTransaccion()
  @HttpCode(204)
  async cambiarContrasena(@SesionDeResidente() s: SesionResidente, @Body() d: CambiarContrasenaResidenteDto): Promise<void> {
    await this.acceso.cambiarContrasena(s, d);
  }

  /** `@SinTransaccion()` por lo mismo que `cuenta/contrasena`. Pide la contraseña y borra la cuenta de la app; el titular y sus datos siguen en la caja (REQ-R24). También sin haber aceptado el aviso de privacidad (spec 023, B-6). */
  @Post('cuenta/eliminar')
  @SinTitular()
  @SinAviso()
  @SinTransaccion()
  @HttpCode(204)
  async eliminar(@SesionDeResidente() s: SesionResidente, @Body() d: EliminarCuentaDto): Promise<void> {
    await this.acceso.eliminarCuenta(s, d.contrasena);
  }
}
