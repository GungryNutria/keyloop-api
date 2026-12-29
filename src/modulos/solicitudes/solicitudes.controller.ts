import { Body, Controller, Get, HttpCode, Module, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse } from '@nestjs/swagger';
import { Permiso } from '../../comun/decoradores';
import {
  AprobarDto, ConsultaHistorialDto, ConsultaSolicitudesDto, HistorialSolicitudesDto, ListaSolicitudesDto, RechazarDto, RegresosAnulacionDto, SolicitarAnulacionDto, SolicitarSuspensionDto, SolicitudCreadaDto, SolicitudDto,
  SugeridoReembolsoDto, SuspensionSolicitadaDto,
} from './solicitudes.dto';
import { CobroModule } from '../cobro/cobro.controller';
import { SolicitudesService } from './solicitudes.service';

@Controller('tickets')
export class AnulacionController {
  constructor(private readonly solicitudes: SolicitudesService) {}

  /**
   * Cualquier usuario de caja solicita; el ticket sigue vigente hasta que otra persona lo autorice (REQ-86). Spec 035: la de un
   * administrador se aprueba en el mismo momento (`estado: 'aprobada'`, el ticket ya quedó anulado).
   */
  @Post(':id/solicitar-anulacion')
  @Permiso('ticket.anular')
  @ApiOkResponse({ type: SolicitudCreadaDto })
  solicitar(@Param('id', ParseUUIDPipe) id: string, @Body() d: SolicitarAnulacionDto): Promise<SolicitudCreadaDto> {
    return this.solicitudes.solicitarAnulacion(id, d.motivo, d.devolucion);
  }

  /** Spec 035: qué le pasaría a cada TAG al anular el ticket, sin escribir nada (los tres roles, como `solicitar-anulacion`: la web muestra el efecto real y no lo inventa; solo tickets de la privada activa). */
  @Get(':id/regresos')
  @Permiso('ticket.anular')
  @ApiOkResponse({ type: RegresosAnulacionDto })
  regresos(@Param('id', ParseUUIDPipe) id: string): Promise<RegresosAnulacionDto> {
    return this.solicitudes.vistaPreviaAnulacion(id);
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
    return this.solicitudes.solicitarSuspension({ tagId: id }, d.motivo, d.reembolso);
  }

  /** Spec 035: el reembolso sugerido de este momento, para decidirlo antes de enviar la suspensión (solo supervisor y administrador). */
  @Get(':id/reembolso-sugerido')
  @Permiso('solicitud.autorizar')
  @ApiOkResponse({ type: SugeridoReembolsoDto })
  sugerido(@Param('id', ParseUUIDPipe) id: string): Promise<SugeridoReembolsoDto> {
    return this.solicitudes.reembolsoSugerido({ tagId: id });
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
    return this.solicitudes.solicitarSuspension({ unidadId: id }, d.motivo, d.reembolso);
  }

  /** Spec 035: el reembolso sugerido de la casa; ver `SuspensionTagController`. */
  @Get(':id/reembolso-sugerido')
  @Permiso('solicitud.autorizar')
  @ApiOkResponse({ type: SugeridoReembolsoDto })
  sugerido(@Param('id', ParseUUIDPipe) id: string): Promise<SugeridoReembolsoDto> {
    return this.solicitudes.reembolsoSugerido({ unidadId: id });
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

  /**
   * Spec 035 (R6): el Historial de las resueltas de la privada, con filtros y total (supervisor y administrador; el cajero recibe 403 y
   * conserva `GET /solicitudes` con las suyas). Va antes de las rutas con `:id`.
   */
  @Get('historial')
  @Permiso('solicitud.autorizar')
  @ApiOkResponse({ type: HistorialSolicitudesDto })
  historial(@Query() q: ConsultaHistorialDto): Promise<HistorialSolicitudesDto> {
    return this.solicitudes.historial(q);
  }

  /** Autoriza un supervisor o administrador que no sea quien solicitó ni quien cobró (principio 2); el administrador también lo suyo (035). */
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

@Module({ imports: [CobroModule], controllers: [AnulacionController, SuspensionTagController, SuspensionCasaController, SolicitudesController], providers: [SolicitudesService] })
export class SolicitudesModule {}
