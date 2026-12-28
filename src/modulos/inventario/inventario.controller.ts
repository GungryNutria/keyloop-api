import { Body, Controller, Get, Headers, HttpCode, Module, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import { Permiso } from '../../comun/decoradores';
import {
  BaseDto, BloqueAgregadoDto, BloqueDeshechoDto, BloqueDto, CambiarEstadoInventarioDto, ConsultaDisponibilidadDto, ConsultaInventarioDto, CrearBaseDto, CrearBloqueDto, DisponibilidadTagDto, ListaBloquesDto, ListaInventarioDto, TagInventarioDetalleDto,
  VistaPreviaBaseDto, VistaPreviaBloqueDto,
} from './inventario.dto';
import { InventarioService } from './inventario.service';

/** Inventario de TAGs (spec 041): supervisor y administrador. */
@Controller('inventario')
@Permiso('inventario.gestionar')
export class InventarioController {
  constructor(private readonly inventario: InventarioService) {}

  @Get('tags')
  @ApiOkResponse({ type: ListaInventarioDto })
  listar(@Query() q: ConsultaInventarioDto): Promise<ListaInventarioDto> {
    return this.inventario.listar(q);
  }

  /** Un TAG con quién lo ha tenido. 404 si no está registrado. */
  @Get('tags/:numero')
  @ApiOkResponse({ type: TagInventarioDetalleDto })
  detalle(@Param('numero') numero: string): Promise<TagInventarioDetalleDto> {
    return this.inventario.detalle(numero);
  }

  /** 422 `TAG_EN_USO` si lo tiene alguien; 422 `TRANSICION_INVALIDA` si ya no está en el estado que se veía. */
  @Post('tags/:numero/estado')
  @HttpCode(200)
  @ApiOkResponse({ type: TagInventarioDetalleDto })
  estado(@Param('numero') numero: string, @Body() d: CambiarEstadoInventarioDto): Promise<TagInventarioDetalleDto> {
    return this.inventario.cambiarEstado(numero, d);
  }

  @Get('bloques')
  @ApiOkResponse({ type: ListaBloquesDto })
  bloques(): Promise<ListaBloquesDto> {
    return this.inventario.listarBloques();
  }

  /** No escribe nada. 422 `BLOQUE_SIN_NUEVOS` si todos están registrados; 422 `BLOQUE_FUERA_DE_RANGO` si pasa de 99999999. */
  @Post('bloques/vista-previa')
  @HttpCode(200)
  @ApiOkResponse({ type: VistaPreviaBloqueDto })
  vistaPrevia(@Body() d: BloqueDto): Promise<VistaPreviaBloqueDto> {
    return this.inventario.vistaPreviaBloque(d);
  }

  /** Con `Idempotency-Key` obligatorio: la misma llave devuelve el mismo bloque. Los errores de la vista previa y 409 `BLOQUE_CAMBIO`. */
  @Post('bloques')
  @ApiOkResponse({ type: BloqueAgregadoDto })
  crear(@Body() d: CrearBloqueDto, @Headers('idempotency-key') llave: string | undefined): Promise<BloqueAgregadoDto> {
    return this.inventario.crearBloque(d, llave);
  }

  /**
   * Inventario base (spec 049): rellena los huecos y genera los siguientes; solo administrador. No escribe nada. 422 `BASE_SIN_NUEVOS` si no falta ninguno;
   * 422 `INVENTARIO_VACIO` sin TAGs y sin `desde`; 422 `BLOQUE_FUERA_DE_RANGO` si pasa de 99999999; 422 `BASE_DEMASIADO_GRANDE` con más de 50,000.
   */
  @Post('base/vista-previa')
  @HttpCode(200)
  @Permiso('inventario.base')
  @ApiOkResponse({ type: VistaPreviaBaseDto })
  vistaPreviaBase(@Body() d: BaseDto): Promise<VistaPreviaBaseDto> {
    return this.inventario.vistaPreviaBase(d);
  }

  /** Con `Idempotency-Key` obligatorio: la misma llave devuelve el mismo. Los errores de la vista previa y 409 `INVENTARIO_CAMBIO`. */
  @Post('base')
  @Permiso('inventario.base')
  @ApiOkResponse({ type: BloqueAgregadoDto })
  crearBase(@Body() d: CrearBaseDto, @Headers('idempotency-key') llave: string | undefined): Promise<BloqueAgregadoDto> {
    return this.inventario.crearBase(d, llave);
  }

  /** 409 `BLOQUE_SIN_LIBRES` si ya no queda ninguno por quitar. Uno de tipo `base`, solo administrador (403 `SIN_PERMISO`). */
  @Post('bloques/:id/deshacer')
  @HttpCode(200)
  @ApiOkResponse({ type: BloqueDeshechoDto })
  deshacer(@Param('id', ParseUUIDPipe) id: string): Promise<BloqueDeshechoDto> {
    return this.inventario.deshacerBloque(id);
  }
}

@Controller('tags')
export class DisponibilidadController {
  constructor(private readonly inventario: InventarioService) {}

  /** Los tres roles: si un número se puede vender y, si no, por qué. */
  @Get('disponibilidad')
  @Permiso('ticket.cobrar')
  @ApiOkResponse({ type: DisponibilidadTagDto })
  disponibilidad(@Query() q: ConsultaDisponibilidadDto): Promise<DisponibilidadTagDto> {
    return this.inventario.disponibilidad(q.numero, q.sustituyeTicketId);
  }
}

@Module({ controllers: [InventarioController, DisponibilidadController], providers: [InventarioService] })
export class InventarioModule {}
