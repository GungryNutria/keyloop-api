import { Body, Controller, Get, Headers, Module, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import { Permiso } from '../../comun/decoradores';
import { CancelacionSolicitadaDto, ConsultaGastosDto, CrearGastoDto, GastoDto, ListaGastosDto, SolicitarCancelacionGastoDto } from './gastos.dto';
import { GastosService } from './gastos.service';

/** Gastos en efectivo de la caja (spec 010). */
@Controller('gastos')
export class GastosController {
  constructor(private readonly gastos: GastosService) {}

  /** Con `Idempotency-Key` obligatorio: la misma llave devuelve el mismo gasto. 409 `DIA_CERRADO` si la caja del día ya se cerró (011); 422
   * `CAJA_SIN_CONFIGURAR` sin cortes ni caja inicial en Configuración (SCRUM-82); 422 `EFECTIVO_INSUFICIENTE` si dejaría la caja en negativo (SCRUM-79; `detalles.maximoCentavos` solo para supervisor y administrador). */
  @Post()
  @Permiso('gasto.registrar')
  @ApiOkResponse({ type: GastoDto })
  crear(@Body() d: CrearGastoDto, @Headers('idempotency-key') llave: string | undefined): Promise<GastoDto> {
    return this.gastos.crear(d, llave);
  }

  /** Los gastos de un día local (por omisión, hoy en la zona de la privada); el cajero solo ve los suyos. */
  @Get()
  @Permiso('gasto.registrar')
  @ApiOkResponse({ type: ListaGastosDto })
  listar(@Query() q: ConsultaGastosDto): Promise<ListaGastosDto> {
    return this.gastos.listar(q);
  }

  /** Crea una solicitud `gasto_cancelacion`; el gasto sigue registrado hasta que otra persona la apruebe en `/solicitudes/:id/aprobar`. */
  @Post(':id/solicitar-cancelacion')
  @Permiso('gasto.cancelar')
  @ApiOkResponse({ type: CancelacionSolicitadaDto })
  solicitarCancelacion(@Param('id', ParseUUIDPipe) id: string, @Body() d: SolicitarCancelacionGastoDto): Promise<CancelacionSolicitadaDto> {
    return this.gastos.solicitarCancelacion(id, d.motivo);
  }
}

@Module({ controllers: [GastosController], providers: [GastosService] })
export class GastosModule {}
