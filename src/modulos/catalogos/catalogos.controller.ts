import { Body, Controller, Get, Module, Param, ParseUUIDPipe, Patch, Post, Put } from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import { Permiso } from '../../comun/decoradores';
import { REGIMENES, USOS } from '../../core/datos-fiscales';
import { CiclosService, DescuentosService, TarifasService } from './catalogos.service';
import {
  CatalogosFiscalesDto, CicloActualDto, CicloDto, CrearCicloDto, CrearDescuentoDto, CrearTarifaDto, DescuentoDto, EditarCicloDto, EditarDescuentoDto, GuardarCicloDto, TarifaDto,
} from './catalogos.dto';

/** Leen todos los que cobran (C S A); cambia el administrador. */
@Controller('tarifas')
export class TarifasController {
  constructor(private readonly tarifas: TarifasService) {}

  @Get('vigente')
  @Permiso('ticket.cobrar')
  @ApiOkResponse({ type: TarifaDto })
  vigente(): Promise<TarifaDto> {
    return this.tarifas.vigente();
  }

  @Get()
  @Permiso('config.administrar')
  @ApiOkResponse({ type: [TarifaDto] })
  listar(): Promise<TarifaDto[]> {
    return this.tarifas.listar();
  }

  /** Nueva versión de precios; aplica solo a lo que se guarde desde su fecha (REQ-94). */
  @Post()
  @Permiso('config.administrar')
  @ApiOkResponse({ type: TarifaDto })
  crear(@Body() dto: CrearTarifaDto): Promise<TarifaDto> {
    return this.tarifas.crear(dto);
  }
}

@Controller('ciclos')
export class CiclosController {
  constructor(private readonly ciclos: CiclosService) {}

  @Get()
  @Permiso('ticket.cobrar')
  @ApiOkResponse({ type: [CicloDto] })
  listar(): Promise<CicloDto[]> {
    return this.ciclos.listar();
  }

  /** Spec 028: el único ciclo escolar que usa la privada. */
  @Get('actual')
  @Permiso('ticket.cobrar')
  @ApiOkResponse({ type: CicloActualDto })
  actual(): Promise<CicloActualDto> {
    return this.ciclos.actual();
  }

  /** Spec 028: crea o cambia el ciclo de la privada. No toca tickets ni lo pagado; nunca choca con un ciclo anterior. */
  @Put('actual')
  @Permiso('config.administrar')
  @ApiOkResponse({ type: CicloActualDto })
  guardarActual(@Body() dto: GuardarCicloDto): Promise<CicloActualDto> {
    return this.ciclos.guardarActual(dto);
  }

  @Post()
  @Permiso('config.administrar')
  @ApiOkResponse({ type: CicloDto })
  crear(@Body() dto: CrearCicloDto): Promise<CicloDto> {
    return this.ciclos.crear(dto);
  }

  @Patch(':id')
  @Permiso('config.administrar')
  @ApiOkResponse({ type: CicloDto })
  editar(@Param('id', ParseUUIDPipe) id: string, @Body() dto: EditarCicloDto): Promise<CicloDto> {
    return this.ciclos.editar(id, dto);
  }
}

@Controller('descuentos')
export class DescuentosController {
  constructor(private readonly descuentos: DescuentosService) {}

  /** El administrador ve todos; los demás, solo los activos. */
  @Get()
  @Permiso('descuento.catalogo')
  @ApiOkResponse({ type: [DescuentoDto] })
  listar(): Promise<DescuentoDto[]> {
    return this.descuentos.listar();
  }

  @Post()
  @Permiso('config.administrar')
  @ApiOkResponse({ type: DescuentoDto })
  crear(@Body() dto: CrearDescuentoDto): Promise<DescuentoDto> {
    return this.descuentos.crear(dto);
  }

  @Patch(':id')
  @Permiso('config.administrar')
  @ApiOkResponse({ type: DescuentoDto })
  editar(@Param('id', ParseUUIDPipe) id: string, @Body() dto: EditarDescuentoDto): Promise<DescuentoDto> {
    return this.descuentos.editar(id, dto);
  }
}

@Controller('catalogos')
export class CatalogosFiscalesController {
  /** Spec 044: regímenes fiscales y usos de CFDI, con sus claves y con qué va cada uno. */
  @Get('fiscales')
  @Permiso('fiscales.capturar')
  @ApiOkResponse({ type: CatalogosFiscalesDto })
  fiscales(): CatalogosFiscalesDto {
    return { regimenes: REGIMENES.map((r) => ({ ...r })), usos: USOS.map((u) => ({ ...u, regimenes: [...u.regimenes] })) };
  }
}

@Module({
  controllers: [CatalogosFiscalesController, TarifasController, CiclosController, DescuentosController],
  providers: [TarifasService, CiclosService, DescuentosService],
  exports: [TarifasService],
})
export class CatalogosModule {}
