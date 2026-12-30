import { Body, Controller, Get, Module, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse } from '@nestjs/swagger';
import { Permiso } from '../../comun/decoradores';
import { AjusteCierreDto, CerrarDiaDto, CierreDiaDto, ConsultaCierreDiaDto } from './cierres.dto';
import { CierresService } from './cierres.service';

/** Cierre de caja del día y privada (spec 011). Lo ven y cierran los tres roles; el cajero, solo el día de hoy (403 `SOLO_DIA_DE_HOY`; spec 053, D6 y D9) y sin ajustar. */
@Controller('cierres')
export class CierresController {
  constructor(private readonly cierres: CierresService) {}

  /** API-1: el corte del día (por omisión, hoy en la zona de la privada), en vivo si está abierto o del snapshot si está cerrado. Al cajero, sin lo que no necesita para cerrar (ver `CierreDiaDto`). */
  @Get('dia')
  @Permiso('cierre.dia')
  @ApiOkResponse({ type: CierreDiaDto })
  dia(@Query() q: ConsultaCierreDiaDto): Promise<CierreDiaDto> {
    return this.cierres.dia(q.fecha);
  }

  /**
   * Cierra el día y congela el snapshot. 409 `DIA_CERRADO`, `CIERRE_FUERA_DE_ORDEN`, `CIFRAS_CAMBIARON` o `AJUSTE_PENDIENTE`;
   * 422 `FECHA_FUTURA`, `RETIRO_MAYOR_QUE_CONTADO`, `OBSERVACIONES_REQUERIDAS`, `SALDO_INICIAL_REQUERIDO` o `SALDO_INICIAL_NO_APLICA`;
   * por el desglose, obligatorio (spec 053), `DESGLOSE_INVALIDO`, `DESGLOSE_NO_COINCIDE`, `DESGLOSE_REQUERIDO`, `RETIRO_SIN_RECIBE` o `RETIRO_SIN_MONTO`.
   * El primer cierre (con saldo inicial) solo lo hace un administrador.
   */
  @Post()
  @Permiso('cierre.dia')
  @ApiCreatedResponse({ type: CierreDiaDto })
  cerrar(@Body() d: CerrarDiaDto): Promise<CierreDiaDto> {
    return this.cierres.cerrar(d);
  }

  /**
   * Ajuste de saldo del último cierre: el administrador lo aplica directo; el supervisor crea una solicitud `cierre_ajuste` que autoriza
   * un administrador. 422 `MOTIVO_REQUERIDO`, `AJUSTE_SIN_CAMBIO` o, por denominación (spec 053), `DESGLOSE_INVALIDO`, `DESGLOSE_NO_COINCIDE`,
   * `DESGLOSE_REQUERIDO`, `DESGLOSE_NO_APLICA` o `AJUSTE_MAYOR_QUE_SALDO`; 409 `NO_ES_ULTIMO_CIERRE` o `SOLICITUD_PENDIENTE`.
   */
  @Post(':id/ajuste')
  @Permiso('cierre.modificar')
  @ApiCreatedResponse({ type: CierreDiaDto })
  ajustar(@Param('id', ParseUUIDPipe) id: string, @Body() d: AjusteCierreDto): Promise<CierreDiaDto> {
    return this.cierres.ajustar(id, d);
  }
}

@Module({ controllers: [CierresController], providers: [CierresService] })
export class CierresModule {}
