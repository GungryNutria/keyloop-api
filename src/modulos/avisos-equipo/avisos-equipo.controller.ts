import { Body, Controller, Get, Headers, HttpCode, Module, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse } from '@nestjs/swagger';
import { Permiso } from '../../comun/decoradores';
import { AvisoDto, CrearAvisoDto, MisAvisosDto } from './avisos-equipo.dto';
import { AvisosEquipoService } from './avisos-equipo.service';

/**
 * Avisos al equipo (spec 056, E4), siempre de la privada activa. La web pregunta por `mios` cada 30 s con `X-Sondeo: 1`, que no renueva la sesión.
 */
@Controller('avisos-equipo')
export class AvisosEquipoController {
  constructor(private readonly avisos: AvisosEquipoService) {}

  /** Los vigentes para mi rol. */
  @Get('mios')
  @ApiOkResponse({ type: MisAvisosDto })
  mios(): Promise<MisAvisosDto> {
    return this.avisos.mios();
  }

  /** Repetirlo no cambia nada. 404 si no es un aviso para mí en esta privada. */
  @Post(':id/entendido')
  @HttpCode(204)
  entendido(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.avisos.entendido(id);
  }

  /** Los 100 más recientes, con su estado. */
  @Get()
  @Permiso('aviso.administrar')
  @ApiOkResponse({ type: [AvisoDto] })
  listar(): Promise<AvisoDto[]> {
    return this.avisos.listar();
  }

  /**
   * Con `Idempotency-Key` obligatorio: la misma llave devuelve el mismo aviso. 422 `FIN_PASADO` o `FIN_ANTES_DE_INICIO`. No se edita: se retira.
   */
  @Post()
  @Permiso('aviso.administrar')
  @ApiCreatedResponse({ type: AvisoDto })
  crear(@Body() d: CrearAvisoDto, @Headers('idempotency-key') llave: string | undefined): Promise<AvisoDto> {
    return this.avisos.crear(d, llave);
  }

  /** Retirarlo otra vez lo devuelve igual. */
  @Post(':id/retirar')
  @HttpCode(200)
  @Permiso('aviso.administrar')
  @ApiOkResponse({ type: AvisoDto })
  retirar(@Param('id', ParseUUIDPipe) id: string): Promise<AvisoDto> {
    return this.avisos.retirar(id);
  }
}

@Module({ controllers: [AvisosEquipoController], providers: [AvisosEquipoService] })
export class AvisosEquipoModule {}
