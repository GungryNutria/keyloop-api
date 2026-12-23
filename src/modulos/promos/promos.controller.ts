import { Body, Controller, Get, Module, Param, ParseEnumPipe, Put } from '@nestjs/common';
import { ApiOkResponse, ApiParam } from '@nestjs/swagger';
import { Permiso } from '../../comun/decoradores';
import { TIPOS_PROMO, type TipoPromo } from '../../core/promos';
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

  /**
   * Enciende, apaga o cambia las fechas de la promo `tipo` (spec 033: `mes_regalo` o `porta_tag_gratis`; otro tipo es 400); deja
   * `promo/activar|desactivar|editar` en la bitácora con su tipo. `PUT /promos/mes_regalo` queda como siempre.
   */
  @Put(':tipo')
  @Permiso('config.administrar')
  @ApiParam({ name: 'tipo', enum: TIPOS_PROMO })
  @ApiOkResponse({ type: PromoDto })
  guardar(@Param('tipo', new ParseEnumPipe(TIPOS_PROMO)) tipo: TipoPromo, @Body() dto: GuardarPromoDto): Promise<PromoDto> {
    return this.promos.guardar(tipo, dto);
  }
}

@Module({ controllers: [PromosController], providers: [PromosService] })
export class PromosModule {}
