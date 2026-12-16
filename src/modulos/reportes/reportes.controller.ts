import { Controller, Get, Module, Query, Res, StreamableFile } from '@nestjs/common';
import { ApiOkResponse, ApiProduces } from '@nestjs/swagger';
import type { Response } from 'express';
import { Permiso } from '../../comun/decoradores';
import { ConsultaReporteCierreDto, ReporteCierreDto } from './reportes.dto';
import { ReportesService } from './reportes.service';

/** Reporte de cierre de caja (spec 012, R-9). Solo supervisor y administrador (D-9, Q4): el cajero recibe 403. */
@Controller('reportes')
export class ReportesController {
  constructor(private readonly reportes: ReportesService) {}

  /** API-5: el reporte del día (por omisión, hoy en la zona de la privada), recalculado en vivo. 422 `FECHA_FUTURA`. */
  @Get('cierre')
  @Permiso('reporte.cierre')
  @ApiOkResponse({ type: ReporteCierreDto })
  cierre(@Query() q: ConsultaReporteCierreDto): Promise<ReporteCierreDto> {
    return this.reportes.cierre(q.fecha);
  }

  /** El mismo reporte en PDF A4 apaisado, generado en el servidor con pdfkit. 422 `FECHA_FUTURA`. */
  @Get('cierre/pdf')
  @Permiso('reporte.cierre')
  @ApiProduces('application/pdf')
  async pdf(@Query() q: ConsultaReporteCierreDto, @Res({ passthrough: true }) res: Response): Promise<StreamableFile> {
    const { datos, nombre } = await this.reportes.pdf(q.fecha);
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${nombre}"`, 'Cache-Control': 'private, no-store' });
    return new StreamableFile(datos);
  }
}

@Module({ controllers: [ReportesController], providers: [ReportesService] })
export class ReportesModule {}
