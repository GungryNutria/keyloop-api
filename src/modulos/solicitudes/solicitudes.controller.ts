import { Body, Controller, Get, HttpCode, Module, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse } from '@nestjs/swagger';
import { Permiso } from '../../comun/decoradores';
import {
  AprobarDto, ConsultaSolicitudesDto, ListaSolicitudesDto, RechazarDto, SolicitarAnulacionDto, SolicitarSuspensionDto, SolicitudCreadaDto, SolicitudDto, SuspensionSolicitadaDto,
} from './solicitudes.dto';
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

/**
 * Spec 019 (T-0 complementario): la suspensión se pide con una justificación y la aprueba otra persona (supervisor o administrador),
 * que decide el reembolso. Mismas reglas que suspender directo (422 `TIENE_ADEUDO`, `SUSPENDER_POR_CASA`, …); 409 `SOLICITUD_PENDIENTE`.
 */
@Controller('tags')
export class SuspensionTagController {
  constructor(private readonly solicitudes: SolicitudesService) {}

  @Post(':id/solicitar-suspension')
  @Permiso('tag.suspender')
  @ApiCreatedResponse({ type: SuspensionSolicitadaDto })
  solicitar(@Param('id', ParseUUIDPipe) id: string, @Body() d: SolicitarSuspensionDto): Promise<SuspensionSolicitadaDto> {
    return this.solicitudes.solicitarSuspension({ tagId: id }, d.motivo);
  }
}

/** Spec 019: la suspensión de una casa (privada por casa; si no, 422 `SUSPENDER_POR_TAG`). */
@Controller('unidades')
export class SuspensionCasaController {
  constructor(private readonly solicitudes: SolicitudesService) {}

  @Post(':id/solicitar-suspension')
  @Permiso('tag.suspender')
  @ApiCreatedResponse({ type: SuspensionSolicitadaDto })
  solicitar(@Param('id', ParseUUIDPipe) id: string, @Body() d: SolicitarSuspensionDto): Promise<SuspensionSolicitadaDto> {
    return this.solicitudes.solicitarSuspension({ unidadId: id }, d.motivo);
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
  @Permiso('solicitud.autorizar')
  @ApiOkResponse({ type: SolicitudDto })
  aprobar(@Param('id', ParseUUIDPipe) id: string, @Body() d: AprobarDto): Promise<SolicitudDto> {
    return this.solicitudes.aprobar(id, d);
  }

  @Post(':id/rechazar')
  @HttpCode(200)
  @Permiso('solicitud.autorizar')
  @ApiOkResponse({ type: SolicitudDto })
  rechazar(@Param('id', ParseUUIDPipe) id: string, @Body() d: RechazarDto): Promise<SolicitudDto> {
    return this.solicitudes.rechazar(id, d);
  }
}

@Module({ controllers: [AnulacionController, SuspensionTagController, SuspensionCasaController, SolicitudesController], providers: [SolicitudesService] })
export class SolicitudesModule {}
