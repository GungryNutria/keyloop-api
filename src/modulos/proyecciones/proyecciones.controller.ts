import { Body, Controller, Get, Module, Post, Query } from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse } from '@nestjs/swagger';
import { Permiso } from '../../comun/decoradores';
import { ConsultaHistorialProyeccionesDto, CorrerProyeccionDto, HistorialProyeccionesDto, ProyeccionDto } from './proyecciones.dto';
import { ProyeccionesService } from './proyecciones.service';

/** Proyección de ingresos de residentes (spec 014). El cajero no la ve (D-11): 403. */
@Controller('proyecciones')
export class ProyeccionesController {
  constructor(private readonly proyecciones: ProyeccionesService) {}

  /**
   * Corre la proyección de M, M+1 y M+2 (botón "Correr proyección") y guarda la corrida en el histórico. `alcance: 'todas'` solo el
   * administrador (si no, 403 `SIN_PERMISO`): cada privada de la sesión más el total, sin matriz. 422 `SIN_TARIFA` si una privada no
   * tiene tarifa vigente.
   */
  @Post()
  @Permiso('reporte.proyeccion')
  @ApiCreatedResponse({ type: ProyeccionDto })
  correr(@Body() d: CorrerProyeccionDto): Promise<ProyeccionDto> {
    return this.proyecciones.correr(d);
  }

  /** Histórico de la privada activa por mes objetivo: lo proyectado en cada corrida contra lo cobrado. 422 `RANGO_INVALIDO`. */
  @Get('historial')
  @Permiso('reporte.proyeccion')
  @ApiOkResponse({ type: HistorialProyeccionesDto })
  historial(@Query() q: ConsultaHistorialProyeccionesDto): Promise<HistorialProyeccionesDto> {
    return this.proyecciones.historial(q);
  }
}

@Module({ controllers: [ProyeccionesController], providers: [ProyeccionesService] })
export class ProyeccionesModule {}
