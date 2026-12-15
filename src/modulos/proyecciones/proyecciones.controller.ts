import { Body, Controller, Get, Module, Param, ParseUUIDPipe, Post, Query, Res, StreamableFile } from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse, ApiProduces } from '@nestjs/swagger';
import type { Response } from 'express';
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

  /**
   * PDF ejecutivo (A4 apaisado) de una corrida guardada (`corridaId` de `POST /proyecciones` o del histórico): indicadores con su
   * gráfica, reparto de lo pendiente, confianza, cohorte y supuestos; en una corrida "Todas", además, el mes en curso por privada.
   * 404 `NO_ENCONTRADO` si la corrida no existe o no es de las privadas de la sesión.
   */
  @Get(':corridaId/pdf')
  @Permiso('reporte.proyeccion')
  @ApiProduces('application/pdf')
  async pdf(@Param('corridaId', ParseUUIDPipe) corridaId: string, @Res({ passthrough: true }) res: Response): Promise<StreamableFile> {
    const { datos, nombre } = await this.proyecciones.pdf(corridaId);
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${nombre}"`, 'Cache-Control': 'private, no-store' });
    return new StreamableFile(datos);
  }
}

@Module({ controllers: [ProyeccionesController], providers: [ProyeccionesService] })
export class ProyeccionesModule {}
