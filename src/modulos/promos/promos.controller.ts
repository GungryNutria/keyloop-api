import { Body, Controller, Get, Module, Put } from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import { Permiso } from '../../comun/decoradores';
import { GuardarPromoDto, PromoDto, PromosDto } from './promos.dto';
import { PromosService } from './promos.service';

/** Configuración → Promos (spec 024): solo el administrador (Q3), como los precios. */
@Controller('promos')
export class PromosController {
  constructor(private readonly promos: PromosService) {}

  /** Las promos de la privada activa con `hoy` de su zona y si aplican hoy. */
  @Get()
  @Permiso('config.administrar')
  @ApiOkResponse({ type: PromosDto })
  listar(): Promise<PromosDto> {
    return this.promos.listar();
  }

  /** Enciende, apaga o cambia las fechas del mes de regalo; deja `promo/activar|desactivar|editar` en la bitácora. */
  @Put('mes_regalo')
  @Permiso('config.administrar')
  @ApiOkResponse({ type: PromoDto })
  guardarMesRegalo(@Body() dto: GuardarPromoDto): Promise<PromoDto> {
    return this.promos.guardarMesRegalo(dto);
  }
}

@Module({ controllers: [PromosController], providers: [PromosService] })
export class PromosModule {}
