import { Body, Controller, Get, Headers, HttpCode, Ip, Module, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { ApiBasicAuth, ApiBearerAuth, ApiBody, ApiCreatedResponse, ApiHeader, ApiOkResponse } from '@nestjs/swagger';
import type { Config } from '../../comun/config';
import { ErrorApi } from '../../comun/error-api';
import { Pasarela, Permiso, Residente, SesionDeResidente, SinTransaccion } from '../../comun/decoradores';
import { PASARELA_PAGOS, pasarelaOpenpay, type PasarelaPagos } from '../../comun/openpay';
import type { SesionResidente } from '../../comun/sesion';
import { CONFIG } from '../../db/db.module';
import { CobroModule } from '../cobro/cobro.controller';
import { APagarDto, ConsultaAPagarDto, CrearPagoEnLineaDto, PagoEnLineaDto } from './pagos-en-linea.dto';
import { BarridoPagos } from './barrido';
import { ConfirmacionPagos } from './confirmacion.service';
import { PagosEnLineaService } from './pagos-en-linea.service';
import {
  ActivacionPagosEnLineaDto, ActivacionPagosEnLineaRespuestaDto, AlertaPagoDto, ConsultaPagosEnLineaDto, DevolucionManualDto, DevolucionManualRespuestaDto, ListaPagosEnLineaDto, ResolverAlertaDto,
} from './pagos-panel.dto';
import { PagosPanelService } from './pagos-panel.service';

/**
 * Pago en línea con tarjeta del portal del residente (spec 020 F2, T-2): `@SinTransaccion()`, porque el Pagar llama a Openpay por HTTP y
 * ninguna transacción puede quedar abierta mientras tanto (el servicio maneja sus tramos con `PagosDb`).
 */
@Controller('residente/pagos')
@Residente()
@SinTransaccion()
@ApiBearerAuth()
export class PagosEnLineaController {
  constructor(private readonly pagos: PagosEnLineaService) {}

  /**
   * Pagar: crea (o devuelve) el intento con el total de lo que debe y lo que vence (lo mismo que la caja y el aviso) y el cargo con
   * redirección en Openpay; la web navega a `url`. Con la sesión de la web o la de la app (spec 055). El cuerpo lleva la
   * versión de los términos y condiciones (`TERMINOS_VIGENTES`, los mismos del portal) que aceptó el residente (obligatoria; 409
   * `TERMINOS_DESACTUALIZADOS` si no es la vigente) y queda como evidencia con el pago, con el hash de la API. Errores: 422 `PAGO_EN_LINEA_NO_DISPONIBLE`, `CORREO_REQUERIDO`, `NADA_QUE_PAGAR` o
   * `TOPE_EXCEDIDO` (S18: más del tope por pago o del tope del día en la privada, por medio; «paga en la caja»); 409 `PAGO_EN_CURSO`; 429
   * `DEMASIADOS_INTENTOS` (5 por hora y 10 por día por cuenta; `detalles.reintentarEn`, en segundos); 502 `PASARELA_FALLO`.
   * Spec 025, T-2: `anual` (los TAGs con anualidad; 422 `ANUALIDAD_NO_DISPONIBLE`). Si la selección pasa del tope por pago, crea solo el
   * primer pago de la división (`GET a-pagar` → `division`); `TOPE_EXCEDIDO` solo si no se puede dividir.
   */
  @Post()
  @ApiHeader({ name: 'Idempotency-Key', required: true, description: 'La misma llave devuelve el mismo pago, sin otro cargo (hasta 100 caracteres).' })
  @ApiCreatedResponse({ type: PagoEnLineaDto })
  crear(@SesionDeResidente() s: SesionResidente, @Body() d: CrearPagoEnLineaDto, @Headers('idempotency-key') llave: string | undefined, @Ip() ip: string): Promise<PagoEnLineaDto> {
    return this.pagos.crear(s, llave, ip, d.terminos, d.anual);
  }

  /**
   * La vista previa del Pagar (T-2b): lo que haría el `POST` (con una llave nueva) en este instante. Si hay un pago abierto vigente del
   * titular, el `POST` devuelve ese pago con su total congelado: sale en `pagoEnCurso`, sin calcular. Si no, lo que congelaría (la misma
   * cuenta), con sus renglones. Errores: 422 `PAGO_EN_LINEA_NO_DISPONIBLE`, `NADA_QUE_PAGAR` o `TOPE_EXCEDIDO` (por pago). Solo el `POST`
   * da `CORREO_REQUERIDO`, `PAGO_EN_CURSO`, 429 `DEMASIADOS_INTENTOS` y el tope del día de la privada.
   * Spec 025, T-2: `?anual=<id>,<id>` (los TAGs con anualidad; 422 `ANUALIDAD_NO_DISPONIBLE`); cada TAG elegible trae su `opcionAnual` y
   * `division` dice en cuántos pagos va la selección. Sin `anual` sigue la selección de una división pendiente (Q-3 B); `?anual=` vacío o
   * `?sinAnual=true` piden explícitamente ninguna anualidad (review #102, M1).
   */
  @Get('a-pagar')
  @ApiOkResponse({ type: APagarDto })
  aPagar(@SesionDeResidente() s: SesionResidente, @Query() q: ConsultaAPagarDto): Promise<APagarDto> {
    if (q.sinAnual && q.anual?.length) {
      throw new ErrorApi(400, 'VALIDACION', 'Hay datos inválidos en la solicitud.', { campos: [{ campo: 'sinAnual', codigo: 'invalido', mensaje: 'No va junto con `anual`.' }] });
    }
    return this.pagos.aPagar(s, q.sinAnual ? [] : q.anual);
  }

  /**
   * Spec 025, T-2 (Q2-A): cancela la referencia de un pago propio que todavía espera el pago (`creando` o `pendiente`); queda `expirado`
   * con motivo `CANCELADO` y deja pagar otra vez. Si la transferencia llega después, se aplica si todavía procede; si no, se devuelve a
   * mano. Con la sesión de la web o la de la app (spec 055). Un pago ajeno o inexistente: 404; en otro estado: 409 `PAGO_NO_CANCELABLE`.
   */
  @Post(':id/cancelar')
  @HttpCode(200)
  @ApiOkResponse({ type: PagoEnLineaDto })
  cancelar(@SesionDeResidente() s: SesionResidente, @Param('id', ParseUUIDPipe) id: string): Promise<PagoEnLineaDto> {
    return this.pagos.cancelar(s, id);
  }

  /**
   * El estado de un pago propio (la página de regreso de Openpay). Un pago ajeno o inexistente: 404. Si sigue `pendiente` (o `expirado`)
   * lo confirma antes con Openpay (a lo más una consulta cada 5 s por pago); nunca se fía del `?id=` del regreso.
   */
  @Get(':id')
  @ApiOkResponse({ type: PagoEnLineaDto })
  ver(@SesionDeResidente() s: SesionResidente, @Param('id', ParseUUIDPipe) id: string): Promise<PagoEnLineaDto> {
    return this.pagos.ver(s, id);
  }
}

/**
 * El webhook de Openpay (spec 020 F2, T-3): `@Pasarela()` (Basic del webhook; sin sesión ni `Origin`; 404 con el modo apagado). Responde
 * 200 a todo lo que no es de un pago nuestro y a los tipos que no usa (Openpay reintenta hasta recibir 200), y 503 si Openpay no respondió
 * la consulta del cargo (para que reintente). Del cuerpo solo se usan el tipo y el id del cargo (y su `order_id`): la confirmación es el GET.
 * Si el freno de 5 s corta la consulta (otra acaba de hacerse), también responde 200: Openpay no reintenta y el pago lo confirman la
 * consulta en curso, el regreso o el barrido (N1 del review #92).
 */
@Controller('pasarela/openpay')
@Pasarela()
@ApiBasicAuth()
export class PasarelaController {
  constructor(private readonly confirmacion: ConfirmacionPagos) {}

  @Post('notificaciones')
  @HttpCode(200)
  @ApiBody({ schema: { type: 'object', description: 'Notificación de Openpay (`type`, `event_date`, `transaction`); solo se leen `type`, `transaction.id` y `transaction.order_id`.' } })
  @ApiOkResponse({ description: 'Recibida.' })
  async notificacion(@Body() cuerpo: unknown): Promise<void> {
    await this.confirmacion.notificacion(cuerpo);
  }
}

/**
 * La lista «Pagos en línea» del panel (spec 020 F2, T-4): supervisor y administrador (`pago.ver`; el cajero, 403). Sin datos de la tarjeta.
 * Las alertas son solo para el panel: ninguna ruta del residente las expone.
 */
@Controller('pagos-en-linea')
export class PagosPanelController {
  constructor(private readonly panel: PagosPanelService) {}

  /**
   * Pagos en línea de las privadas de la sesión (o de `privadaId`), del más reciente al más viejo, con sus alertas, el latido del barrido
   * (alerta «barrido caído» a los 45 min sin corrida) y el interruptor del Pagar de cada privada. Filtros: `estado`, `desde`/`hasta` (día
   * local por `creadoEn`) y `conAlerta`. `privadaId` fuera de la sesión: 403 `SIN_PERMISO`.
   */
  @Get()
  @Permiso('pago.ver')
  @ApiOkResponse({ type: ListaPagosEnLineaDto })
  listar(@Query() q: ConsultaPagosEnLineaDto): Promise<ListaPagosEnLineaDto> {
    return this.panel.listar(q);
  }

  /**
   * Resuelve a mano una alerta abierta con lo que se hizo (`motivo`, obligatorio). No mueve el pago ni el ticket; queda en la bitácora del
   * pago. 404 `NO_ENCONTRADO` (no existe o es de otra privada), 409 `ALERTA_RESUELTA`.
   */
  @Post('alertas/:id/resolver')
  @HttpCode(200)
  @Permiso('pago.resolverAlerta')
  @ApiOkResponse({ type: AlertaPagoDto })
  resolver(@Param('id', ParseUUIDPipe) id: string, @Body() d: ResolverAlertaDto): Promise<AlertaPagoDto> {
    return this.panel.resolver(id, d.motivo);
  }

  /**
   * Spec 025, T-3 (ADR 0008 §6, Q-4): registra la devolución manual de un SPEI (Openpay no devuelve SPEI): la oficina pidió la CLABE por
   * teléfono (no se manda ni se guarda), transfirió y aquí registra la clave de rastreo. Supervisor y administrador (`pago.resolverAlerta`).
   * Sin `devolucionId`, el pago `por_reembolsar` pasa a `reembolsado`; con él, esa devolución por suspensión `manual` queda `hecha`. Cierra
   * su alerta `DEVOLUCION_MANUAL` y queda en la bitácora del pago. 404 `NO_ENCONTRADO` (no existe o es de otra privada); 409
   * `PAGO_NO_SPEI`, `PAGO_NO_POR_REEMBOLSAR`, `DEVOLUCION_NO_MANUAL` o `DEVOLUCION_NO_PENDIENTE`.
   */
  @Post(':id/devolucion-manual')
  @HttpCode(200)
  @Permiso('pago.resolverAlerta')
  @ApiOkResponse({ type: DevolucionManualRespuestaDto })
  devolucionManual(@Param('id', ParseUUIDPipe) id: string, @Body() d: DevolucionManualDto): Promise<DevolucionManualRespuestaDto> {
    return this.panel.devolucionManual(id, d);
  }

  /** Enciende o apaga el Pagar del portal en la privada activa (piloto; solo el administrador). Nunca corta las confirmaciones (S1). Bitácora. */
  @Put('activacion')
  @Permiso('config.administrar')
  @ApiOkResponse({ type: ActivacionPagosEnLineaRespuestaDto })
  activar(@Body() d: ActivacionPagosEnLineaDto): Promise<ActivacionPagosEnLineaRespuestaDto> {
    return this.panel.activar(d);
  }
}

@Module({
  imports: [CobroModule],
  controllers: [PagosEnLineaController, PasarelaController, PagosPanelController],
  providers: [
    PagosPanelService,
    PagosEnLineaService,
    ConfirmacionPagos,
    BarridoPagos,
    // La pasarela real sale del modo (sandbox o producción); con `apagado` no hay credenciales y el servicio responde antes de usarla.
    { provide: PASARELA_PAGOS, inject: [CONFIG], useFactory: (c: Config): PasarelaPagos => pasarelaOpenpay(c.pagosEnLinea.openpay) },
  ],
})
export class PagosEnLineaModule {}
