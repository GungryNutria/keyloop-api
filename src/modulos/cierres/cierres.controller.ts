import { Body, Controller, Get, Headers, HttpCode, Module, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiCreatedResponse, ApiHeader, ApiOkResponse } from '@nestjs/swagger';
import { Permiso } from '../../comun/decoradores';
import { AjusteCierreDto, CerrarDiaDto, CierreDiaDto, ConsultaCierreDiaDto, CorreccionDto, GuardarCorreccionDto, VistaCorreccionDto } from './cierres.dto';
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
   * 422 `FECHA_FUTURA`, `RETIRO_MAYOR_QUE_CONTADO`, `OBSERVACIONES_REQUERIDAS`, `SALDO_INICIAL_REQUERIDO`, `SALDO_INICIAL_NO_APLICA` o
   * `EFECTIVO_INSUFICIENTE` (SCRUM-79: un día atrasado que dejaría la caja en negativo por lo que ya salió después);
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
   * `DESGLOSE_REQUERIDO`, `DESGLOSE_NO_APLICA` o `AJUSTE_MAYOR_QUE_SALDO`; 422 `EFECTIVO_INSUFICIENTE` si baja el saldo a menos de lo que ya salió después (spec 057);
   * 409 `NO_ES_ULTIMO_CIERRE`, `SOLICITUD_PENDIENTE` o, si tiene correcciones, `CIFRAS_CAMBIARON`.
   */
  @Post(':id/ajuste')
  @Permiso('cierre.modificar')
  @ApiCreatedResponse({ type: CierreDiaDto })
  ajustar(@Param('id', ParseUUIDPipe) id: string, @Body() d: AjusteCierreDto): Promise<CierreDiaDto> {
    return this.cierres.ajustar(id, d);
  }

  /** Spec 057: cómo quedarían las cifras al corregir este corte, con las mismas reglas que guardar. No escribe nada. */
  @Post(':id/correcciones/vista-previa')
  @HttpCode(200)
  @Permiso('cierre.corregir')
  @ApiOkResponse({ type: VistaCorreccionDto })
  vistaCorreccion(@Param('id', ParseUUIDPipe) id: string, @Body() d: CorreccionDto): Promise<VistaCorreccionDto> {
    return this.cierres.vistaCorreccion(id, d);
  }

  /**
   * Spec 057: corrige un corte cerrado, el último o uno anterior. Cambia su saldo a continuar y, en el corte siguiente, el saldo inicial, el esperado y
   * la diferencia. La misma llave devuelve lo ya guardado (en otro corte o con otros datos, 400). 409 `CIFRAS_CAMBIARON` o `SOLICITUD_PENDIENTE`
   * (ajuste por autorizar de este corte, `detalles.solicitudId`); 422 `MOTIVO_REQUERIDO`, `DESGLOSE_REQUERIDO`, `DESGLOSE_INVALIDO`, `DESGLOSE_NO_COINCIDE`,
   * `CORRECCION_MAYOR_QUE_SALDO` (`detalles.denominaciones`), `EFECTIVO_INSUFICIENTE` (`detalles.maximoCentavos`), `CORTE_SIN_DESGLOSE` o `SIGUIENTE_SIN_DESGLOSE`.
   */
  @Post(':id/correcciones')
  @Permiso('cierre.corregir')
  @ApiHeader({ name: 'Idempotency-Key', required: true, description: 'Hasta 100 caracteres.' })
  @ApiCreatedResponse({ type: CierreDiaDto })
  corregir(@Param('id', ParseUUIDPipe) id: string, @Body() d: GuardarCorreccionDto, @Headers('idempotency-key') llave: string | undefined): Promise<CierreDiaDto> {
    return this.cierres.corregir(id, d, llave);
  }
}

@Module({ controllers: [CierresController], providers: [CierresService] })
export class CierresModule {}
