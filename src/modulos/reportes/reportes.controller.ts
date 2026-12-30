import { Controller, Get, Module, Query, Res, StreamableFile } from '@nestjs/common';
import { ApiOkResponse, ApiProduces } from '@nestjs/swagger';
import type { Response } from 'express';
import { Permiso } from '../../comun/decoradores';
import { ConsultaReporteAnioDto, ConsultaReporteMesDto, ReportePeriodoDto } from './periodo.dto';
import { ConsultaReporteCierreDto, ReporteCierreDto } from './reportes.dto';
import { ReportesService } from './reportes.service';

function descargar(res: Response, { datos, nombre }: { datos: Buffer; nombre: string }): StreamableFile {
  res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${nombre}"`, 'Cache-Control': 'private, no-store' });
  return new StreamableFile(datos);
}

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
    return descargar(res, await this.reportes.pdf(q.fecha));
  }

  /** Spec 054: el reporte del mes (por omisión, el mes en curso en la zona de la privada), con una fila por día. 422 `FECHA_FUTURA`. */
  @Get('mes')
  @Permiso('reporte.cierre')
  @ApiOkResponse({ type: ReportePeriodoDto })
  mes(@Query() q: ConsultaReporteMesDto): Promise<ReportePeriodoDto> {
    return this.reportes.periodo('mes', q.mes);
  }

  /** Spec 054: el reporte del mes en PDF carta apaisado, con los mismos datos que `GET /reportes/mes`. 422 `FECHA_FUTURA`. */
  @Get('mes/pdf')
  @Permiso('reporte.cierre')
  @ApiProduces('application/pdf')
  async mesPdf(@Query() q: ConsultaReporteMesDto, @Res({ passthrough: true }) res: Response): Promise<StreamableFile> {
    return descargar(res, await this.reportes.pdfPeriodo('mes', q.mes));
  }

  /** Spec 054: el reporte del año (por omisión, el año en curso en la zona de la privada), con una fila por mes. 422 `FECHA_FUTURA`. */
  @Get('anio')
  @Permiso('reporte.cierre')
  @ApiOkResponse({ type: ReportePeriodoDto })
  anio(@Query() q: ConsultaReporteAnioDto): Promise<ReportePeriodoDto> {
    return this.reportes.periodo('anio', q.anio);
  }

  /** Spec 054: el reporte del año en PDF carta apaisado, con los mismos datos que `GET /reportes/anio`. 422 `FECHA_FUTURA`. */
  @Get('anio/pdf')
  @Permiso('reporte.cierre')
  @ApiProduces('application/pdf')
  async anioPdf(@Query() q: ConsultaReporteAnioDto, @Res({ passthrough: true }) res: Response): Promise<StreamableFile> {
    return descargar(res, await this.reportes.pdfPeriodo('anio', q.anio));
  }
}

@Module({ controllers: [ReportesController], providers: [ReportesService] })
export class ReportesModule {}
