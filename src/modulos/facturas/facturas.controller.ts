import { Body, Controller, Get, HttpCode, Module, Param, ParseUUIDPipe, Post, Query, Res, StreamableFile } from '@nestjs/common';
import { ApiOkResponse, ApiProduces } from '@nestjs/swagger';
import type { Response } from 'express';
import { Permiso } from '../../comun/decoradores';
import { TIPO_XLSX } from './escritor-facturas';
import { ConsultaFacturasDto, FacturaDto, FacturaHechaDto, FiltroFacturasDto, ListaFacturasDto, PorAtenderDto, RechazarFacturaDto } from './facturas.dto';
import { FacturasService } from './facturas.service';

/**
 * Las facturas que piden los tickets (spec 044): supervisor y administrador. Repetir la misma acción devuelve la factura como quedó; si ya cambió por
 * otra cosa (otra persona la atendió o se anuló el ticket), 409 `FACTURA_YA_ATENDIDA` con `detalles.estado`.
 */
@Controller('facturas')
@Permiso('factura.gestionar')
export class FacturasController {
  constructor(private readonly facturas: FacturasService) {}

  @Get()
  @ApiOkResponse({ type: ListaFacturasDto })
  listar(@Query() q: ConsultaFacturasDto): Promise<ListaFacturasDto> {
    return this.facturas.listar(q);
  }

  /** Cuántas faltan por atender (pendientes y por cancelar), aparte de las solicitudes por autorizar. */
  @Get('pendientes')
  @ApiOkResponse({ type: PorAtenderDto })
  async pendientes(): Promise<PorAtenderDto> {
    return { porAtender: await this.facturas.porAtender() };
  }

  /** El Excel de lo filtrado, con todos los datos de cada factura. Queda en la bitácora quién lo sacó. 422 `EXPORTACION_GRANDE` si pasan de 5,000. */
  @Post('exportar')
  @HttpCode(200)
  @ApiProduces(TIPO_XLSX)
  async exportar(@Body() q: FiltroFacturasDto, @Res({ passthrough: true }) res: Response): Promise<StreamableFile> {
    const { datos, nombre } = await this.facturas.exportar(q);
    res.set({ 'Content-Type': TIPO_XLSX, 'Content-Disposition': `attachment; filename="${nombre}"`, 'Cache-Control': 'private, no-store' });
    return new StreamableFile(datos);
  }

  /** 409 `DATOS_FISCALES_CAMBIARON` si los datos no son los que se veían; 422 `DATOS_FISCALES_REQUERIDOS` si el titular no tiene. */
  @Post(':id/hecha')
  @HttpCode(200)
  @ApiOkResponse({ type: FacturaDto })
  hecha(@Param('id', ParseUUIDPipe) id: string, @Body() d: FacturaHechaDto): Promise<FacturaDto> {
    return this.facturas.hecha(id, d);
  }

  /** No cambia el cobro. */
  @Post(':id/rechazar')
  @HttpCode(200)
  @ApiOkResponse({ type: FacturaDto })
  rechazar(@Param('id', ParseUUIDPipe) id: string, @Body() d: RechazarFacturaDto): Promise<FacturaDto> {
    return this.facturas.rechazar(id, d.motivo);
  }

  /** Solo en `por_cancelar`: el ticket se anuló con la factura hecha y ya se canceló ante el SAT. */
  @Post(':id/cancelada')
  @HttpCode(200)
  @ApiOkResponse({ type: FacturaDto })
  cancelada(@Param('id', ParseUUIDPipe) id: string): Promise<FacturaDto> {
    return this.facturas.canceladaAnteSat(id);
  }
}

@Module({ controllers: [FacturasController], providers: [FacturasService] })
export class FacturasModule {}
