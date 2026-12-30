import { Body, Controller, Get, Headers, HttpCode, Module, Param, ParseUUIDPipe, Post, Query, Res, StreamableFile } from '@nestjs/common';
import { ApiOkResponse, ApiProduces, ApiQuery } from '@nestjs/swagger';
import type { Response } from 'express';
import { Permiso } from '../../comun/decoradores';
import { CatalogosModule } from '../catalogos/catalogos.controller';
import { ConfiguracionModule } from '../configuracion/configuracion.controller';
import { VistaPreviaTicketDto } from '../configuracion/configuracion.dto';
import { TitularesModule } from '../titulares/titulares.controller';
import {
  BorradorDto, ConsultaPdfDto, ConsultaPropuestaDto, ConsultaTicketsDto, CrearTicketDto, PaginaTicketsDto, PropuestaDto, TicketCreadoDto, TicketDetalleDto, VistaPreviaDto,
} from './cobro.dto';
import { AltasController, AltasService } from './altas.controller';
import { AnulacionTickets } from './anulacion';
import { CobroService } from './cobro.service';
import { MiResumenDto } from './mi-resumen.dto';
import { MiResumenService } from './mi-resumen.service';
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
    return this.cobro.propuesta(q.titularId, { reanudarTagId: q.reanudarTagId, reanudarCasa: q.reanudarCasa === 'true' }, q.anulaTicketId);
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
    private readonly resumen: MiResumenService,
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

  /** Spec 056: lo que cobró quien consulta, hoy y en el mes, y sus atenciones por día. Sin parámetros: no se puede pedir el de otro. Va antes de `:id`. */
  @Get('mi-resumen')
  @Permiso('ticket.cobrar')
  @ApiOkResponse({ type: MiResumenDto })
  miResumen(): Promise<MiResumenDto> {
    return this.resumen.leer();
  }

  @Get(':id')
  @Permiso('ticket.cobrar')
  @ApiOkResponse({ type: TicketDetalleDto })
  detalle(@Param('id', ParseUUIDPipe) id: string): Promise<TicketDetalleDto> {
    return this.tickets.detalle(id);
  }

  /** El PDF del ticket: `80mm` (por omisión, el del rollo) o `carta` (solo para descargar). Siempre con el diseño vigente y los precios guardados. */
  @Get(':id/pdf')
  @Permiso('ticket.reimprimir')
  @ApiQuery({ name: 'formato', required: false, enum: ['80mm', 'carta'] })
  @ApiProduces('application/pdf')
  async verPdf(@Param('id', ParseUUIDPipe) id: string, @Query() q: ConsultaPdfDto, @Res({ passthrough: true }) res: Response): Promise<StreamableFile> {
    const { datos, folio } = await this.pdf.pdf(id, q.formato ?? '80mm');
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="ticket-${folio ?? id}.pdf"`, 'Cache-Control': 'private, no-store' });
    return new StreamableFile(datos);
  }
}

@Controller('configuracion/ticket')
export class ConfiguracionTicketController {
  constructor(private readonly pdf: PdfService) {}

  /** PDF de 80 mm con un ticket de muestra y los textos del cuerpo (o los guardados); no guarda nada. */
  @Post('vista-previa')
  @HttpCode(200)
  @Permiso('config.administrar')
  @ApiProduces('application/pdf')
  async vistaPrevia(@Body() d: VistaPreviaTicketDto, @Res({ passthrough: true }) res: Response): Promise<StreamableFile> {
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': 'inline; filename="vista-previa-ticket.pdf"', 'Cache-Control': 'private, no-store' });
    return new StreamableFile(await this.pdf.vistaPrevia(d));
  }
}

@Module({
  imports: [CatalogosModule, TitularesModule, ConfiguracionModule],
  controllers: [CobroController, TicketsController, AltasController, ConfiguracionTicketController],
  providers: [AltasService, CobroService, TicketsService, MiResumenService, PdfService, AnulacionTickets],
  exports: [TicketsService, CobroService, PdfService, AnulacionTickets],
})
export class CobroModule {}
