import { Body, Controller, Get, Headers, HttpCode, Module, Param, ParseUUIDPipe, Post, Query, Res, StreamableFile } from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import type { Response } from 'express';
import { Permiso } from '../../comun/decoradores';
import { CatalogosModule } from '../catalogos/catalogos.controller';
import { ConfiguracionModule } from '../configuracion/configuracion.controller';
import { TitularesModule } from '../titulares/titulares.controller';
import {
  BorradorDto, ConsultaPropuestaDto, ConsultaTicketsDto, CrearTicketDto, PaginaTicketsDto, PropuestaDto, TicketCreadoDto, TicketDetalleDto, VistaPreviaDto,
} from './cobro.dto';
import { CobroService } from './cobro.service';
import { PdfService } from './pdf/pdf.service';
import { TicketsService } from './tickets.service';

@Controller('cobro')
export class CobroController {
  constructor(private readonly cobro: CobroService) {}

  /** TAGs que entran solos al ticket de un titular (D-2) con los meses o el ciclo propuestos (REQ-60, REQ-96). */
  @Get('propuesta')
  @Permiso('ticket.cobrar')
  @ApiOkResponse({ type: PropuestaDto })
  propuesta(@Query() q: ConsultaPropuestaDto): Promise<PropuestaDto> {
    return this.cobro.propuesta(q.titularId);
  }

  /** La cuenta la hace siempre el servidor; no escribe nada. */
  @Post('vista-previa')
  @HttpCode(200)
  @Permiso('ticket.cobrar')
  @ApiOkResponse({ type: VistaPreviaDto })
  vistaPrevia(@Body() d: BorradorDto): Promise<VistaPreviaDto> {
    return this.cobro.vistaPrevia(d);
  }
}

@Controller('tickets')
export class TicketsController {
  constructor(
    private readonly cobro: CobroService,
    private readonly tickets: TicketsService,
    private readonly pdf: PdfService,
  ) {}

  /** Con `Idempotency-Key`: la misma llave devuelve el mismo ticket. */
  @Post()
  @Permiso('ticket.cobrar')
  @ApiOkResponse({ type: TicketCreadoDto })
  crear(@Body() d: CrearTicketDto, @Headers('idempotency-key') llave: string | undefined): Promise<TicketCreadoDto> {
    return this.cobro.crear(d, llave);
  }

  @Get()
  @Permiso('ticket.cobrar')
  @ApiOkResponse({ type: PaginaTicketsDto })
  listar(@Query() q: ConsultaTicketsDto): Promise<PaginaTicketsDto> {
    return this.tickets.listar(q);
  }

  @Get(':id')
  @Permiso('ticket.cobrar')
  @ApiOkResponse({ type: TicketDetalleDto })
  detalle(@Param('id', ParseUUIDPipe) id: string): Promise<TicketDetalleDto> {
    return this.tickets.detalle(id);
  }

  /** El PDF del ticket, en el formato de la privada (carta u 80 mm). */
  @Get(':id/pdf')
  @Permiso('ticket.reimprimir')
  async verPdf(@Param('id', ParseUUIDPipe) id: string, @Res({ passthrough: true }) res: Response): Promise<StreamableFile> {
    const { datos, folio } = await this.pdf.pdf(id);
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="ticket-${folio ?? id}.pdf"`, 'Cache-Control': 'private, no-store' });
    return new StreamableFile(datos);
  }
}

@Module({
  imports: [CatalogosModule, TitularesModule, ConfiguracionModule],
  controllers: [CobroController, TicketsController],
  providers: [CobroService, TicketsService, PdfService],
  exports: [TicketsService, CobroService],
})
export class CobroModule {}
