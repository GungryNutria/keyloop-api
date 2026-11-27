import { Body, Controller, Get, HttpCode, Module, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import { Permiso } from '../../comun/decoradores';
import { AprobarDto, ConsultaSolicitudesDto, ListaSolicitudesDto, RechazarDto, SolicitarAnulacionDto, SolicitudCreadaDto, SolicitudDto } from './solicitudes.dto';
import { SolicitudesService } from './solicitudes.service';

@Controller('tickets')
export class AnulacionController {
  constructor(private readonly solicitudes: SolicitudesService) {}

  /** Cualquier usuario de caja solicita; el ticket sigue vigente hasta que otra persona lo autorice (REQ-86). */
  @Post(':id/solicitar-anulacion')
  @Permiso('ticket.anular')
  @ApiOkResponse({ type: SolicitudCreadaDto })
  solicitar(@Param('id', ParseUUIDPipe) id: string, @Body() d: SolicitarAnulacionDto): Promise<SolicitudCreadaDto> {
    return this.solicitudes.solicitarAnulacion(id, d.motivo);
  }
}

@Controller('solicitudes')
export class SolicitudesController {
  constructor(private readonly solicitudes: SolicitudesService) {}

  /** El cajero ve las suyas (con el motivo de un rechazo); supervisor y administrador, todas las de la privada. */
  @Get()
  @Permiso('ticket.anular')
  @ApiOkResponse({ type: ListaSolicitudesDto })
  listar(@Query() q: ConsultaSolicitudesDto): Promise<ListaSolicitudesDto> {
    return this.solicitudes.listar(q);
  }

  /** Autoriza un supervisor o administrador que no sea quien solicitó ni quien cobró (principio 2). */
  @Post(':id/aprobar')
  @HttpCode(200)
  @Permiso('tag.activarReposicion')
  @ApiOkResponse({ type: SolicitudDto })
  aprobar(@Param('id', ParseUUIDPipe) id: string, @Body() d: AprobarDto): Promise<SolicitudDto> {
    return this.solicitudes.aprobar(id, d);
  }

  @Post(':id/rechazar')
  @HttpCode(200)
  @Permiso('tag.activarReposicion')
  @ApiOkResponse({ type: SolicitudDto })
  rechazar(@Param('id', ParseUUIDPipe) id: string, @Body() d: RechazarDto): Promise<SolicitudDto> {
    return this.solicitudes.rechazar(id, d);
  }
}

@Module({ controllers: [AnulacionController, SolicitudesController], providers: [SolicitudesService] })
export class SolicitudesModule {}
