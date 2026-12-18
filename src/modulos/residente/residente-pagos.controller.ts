import { Controller, Get, Module, Param, ParseUUIDPipe, Query, Res, StreamableFile } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiProduces, ApiQuery } from '@nestjs/swagger';
import type { Response } from 'express';
import { Residente } from '../../comun/decoradores';
import { CobroModule } from '../cobro/cobro.controller';
import { AdeudoResidenteDto, ConsultaPdfResidenteDto, ConsultaTicketsResidenteDto, PaginaTicketsResidenteDto } from './residente-pagos.dto';
import { ResidentePagosService } from './residente-pagos.service';

/** Adeudo en pesos, tickets propios y su PDF (spec 020, F1): solo lectura; `Authorization: Bearer` (app) o la cookie del residente (web), como el resto de `/residente`. */
@Controller('residente')
@Residente()
@ApiBearerAuth()
export class ResidentePagosController {
  constructor(private readonly pagos: ResidentePagosService) {}

  @Get('adeudo')
  @ApiOkResponse({ type: AdeudoResidenteDto })
  adeudo(): Promise<AdeudoResidenteDto> {
    return this.pagos.adeudo();
  }

  @Get('tickets')
  @ApiOkResponse({ type: PaginaTicketsResidenteDto })
  tickets(@Query() q: ConsultaTicketsResidenteDto): Promise<PaginaTicketsResidenteDto> {
    return this.pagos.tickets(q);
  }

  /** El PDF de un ticket propio, el de la caja sin el nombre del cajero ni el motivo de la anulación: `80mm` (por omisión) o `carta`. */
  @Get('tickets/:id/pdf')
  @ApiQuery({ name: 'formato', required: false, enum: ['80mm', 'carta'] })
  @ApiProduces('application/pdf')
  async pdf(@Param('id', ParseUUIDPipe) id: string, @Query() q: ConsultaPdfResidenteDto, @Res({ passthrough: true }) res: Response): Promise<StreamableFile> {
    const { datos, folio } = await this.pagos.pdf(id, q.formato ?? '80mm');
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="ticket-${folio ?? id}.pdf"`, 'Cache-Control': 'private, no-store' });
    return new StreamableFile(datos);
  }
}

/** Módulo aparte de `ResidenteModule` para no cargar el cobro (y pdfkit, ESM) en las pruebas unitarias que importan aquel. */
@Module({
  imports: [CobroModule],
  controllers: [ResidentePagosController],
  providers: [ResidentePagosService],
})
export class ResidentePagosModule {}
