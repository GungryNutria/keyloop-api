import { Body, Controller, Get, Headers, Ip, Module, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiCreatedResponse, ApiHeader, ApiOkResponse } from '@nestjs/swagger';
import type { Config } from '../../comun/config';
import { Residente, SesionDeResidente, SinTransaccion } from '../../comun/decoradores';
import { PASARELA_PAGOS, pasarelaOpenpay, type PasarelaPagos } from '../../comun/openpay';
import type { SesionResidente } from '../../comun/sesion';
import { CONFIG } from '../../db/db.module';
import { CobroModule } from '../cobro/cobro.controller';
import { CrearPagoEnLineaDto, PagoEnLineaDto } from './pagos-en-linea.dto';
import { PagosEnLineaService } from './pagos-en-linea.service';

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
   * redirección en Openpay; la web navega a `url`. Solo con la sesión web (403 `PAGO_SOLO_WEB` con el Bearer de la app). Errores: 422
   * `PAGO_EN_LINEA_NO_DISPONIBLE`, `CORREO_REQUERIDO`, `NADA_QUE_PAGAR` o `TOPE_EXCEDIDO` (S18: más de $5,000.00 el pago o de $20,000.00 al
   * día en la privada; «paga en la caja»); 409 `PAGO_EN_CURSO`; 429 `DEMASIADOS_INTENTOS` (5 por hora y 10
   * por día por cuenta); 502 `PASARELA_FALLO`.
   */
  @Post()
  @ApiHeader({ name: 'Idempotency-Key', required: true, description: 'La misma llave devuelve el mismo pago, sin otro cargo (hasta 100 caracteres).' })
  @ApiCreatedResponse({ type: PagoEnLineaDto })
  crear(@SesionDeResidente() s: SesionResidente, @Body() _d: CrearPagoEnLineaDto, @Headers('idempotency-key') llave: string | undefined, @Ip() ip: string): Promise<PagoEnLineaDto> {
    return this.pagos.crear(s, llave, ip);
  }

  /** El estado de un pago propio (la página de regreso de Openpay). Un pago ajeno o inexistente: 404. */
  @Get(':id')
  @ApiOkResponse({ type: PagoEnLineaDto })
  ver(@SesionDeResidente() s: SesionResidente, @Param('id', ParseUUIDPipe) id: string): Promise<PagoEnLineaDto> {
    return this.pagos.ver(s, id);
  }
}

@Module({
  imports: [CobroModule],
  controllers: [PagosEnLineaController],
  providers: [
    PagosEnLineaService,
    // La pasarela real sale del modo (sandbox o producción); con `apagado` no hay credenciales y el servicio responde antes de usarla.
    { provide: PASARELA_PAGOS, inject: [CONFIG], useFactory: (c: Config): PasarelaPagos => pasarelaOpenpay(c.pagosEnLinea.openpay) },
  ],
})
export class PagosEnLineaModule {}
