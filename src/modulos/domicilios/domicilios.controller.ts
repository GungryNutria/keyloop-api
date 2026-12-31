import { Body, Controller, HttpCode, Module, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiBody, ApiOkResponse } from '@nestjs/swagger';
import { Permiso } from '../../comun/decoradores';
import { ColoniaDto, EdificioDto } from '../calles/calles.dto';
import {
  BajaHechaDto, BajaNivelDto, BajaVaciasDto, BajaVaciasHechaDto, ColoniaEditadaDto, CrearEdificioDto, EdificioEditadoDto, EditarEdificioDto, MoverPedidoDto, MovidoDto, NombreColoniaDto, VistaPreviaMoverDto,
  VistaPreviaMoverPedidoDto,
} from './domicilios.dto';
import { DomiciliosService } from './domicilios.service';

/** Configuración › Domicilios (spec 058, E4). Todo es del administrador; las listas están en `calles.controller.ts`. */
@Controller()
@Permiso('config.administrar')
export class ConfigurarDomiciliosController {
  constructor(private readonly domicilios: DomiciliosService) {}

  /** 409 `COLONIA_DUPLICADA` con `detalles.existente`. */
  @Post('colonias')
  @ApiOkResponse({ type: ColoniaDto })
  crearColonia(@Body() d: NombreColoniaDto): Promise<ColoniaDto> {
    return this.domicilios.crearColonia(d);
  }

  @Patch('colonias/:id')
  @ApiOkResponse({ type: ColoniaEditadaDto })
  editarColonia(@Param('id', ParseUUIDPipe) id: string, @Body() d: NombreColoniaDto): Promise<ColoniaEditadaDto> {
    return this.domicilios.editarColonia(id, d);
  }

  /** 409 `DOMICILIO_CON_RESIDENTES` o, sin `incluirVacios`, 409 `DOMICILIO_CON_VACIOS` (`detalles: {calles, edificios, domicilios}`). */
  @Post('colonias/:id/baja')
  @HttpCode(200)
  @ApiBody({ type: BajaNivelDto, required: false })
  @ApiOkResponse({ type: BajaHechaDto })
  bajaColonia(@Param('id', ParseUUIDPipe) id: string, @Body() d: BajaNivelDto): Promise<BajaHechaDto> {
    return this.domicilios.baja('colonia', id, d.incluirVacios);
  }

  /** 409 `EDIFICIO_DUPLICADO` con `detalles.existente`. */
  @Post('calles/:id/edificios')
  @ApiOkResponse({ type: EdificioDto })
  crearEdificio(@Param('id', ParseUUIDPipe) id: string, @Body() d: CrearEdificioDto): Promise<EdificioDto> {
    return this.domicilios.crearEdificio(id, d);
  }

  /** Renombrar rehace la clave de sus casas: 409 `UNIDADES_EN_CONFLICTO` (`detalles.conflictos`) si una choca con otra. */
  @Patch('edificios/:id')
  @ApiOkResponse({ type: EdificioEditadoDto })
  editarEdificio(@Param('id', ParseUUIDPipe) id: string, @Body() d: EditarEdificioDto): Promise<EdificioEditadoDto> {
    return this.domicilios.editarEdificio(id, d);
  }

  @Post('edificios/:id/baja')
  @HttpCode(200)
  @ApiBody({ type: BajaNivelDto, required: false })
  @ApiOkResponse({ type: BajaHechaDto })
  bajaEdificio(@Param('id', ParseUUIDPipe) id: string, @Body() d: BajaNivelDto): Promise<BajaHechaDto> {
    return this.domicilios.baja('edificio', id, d.incluirVacios);
  }

  /** Departamentos vacíos, todo o nada: 409 `DOMICILIO_CON_RESIDENTES` (`detalles.casas`) si alguno está ocupado; 404 si uno no es de la privada. */
  @Post('unidades/baja-vacias')
  @HttpCode(200)
  @ApiOkResponse({ type: BajaVaciasHechaDto })
  bajaVacias(@Body() d: BajaVaciasDto): Promise<BajaVaciasHechaDto> {
    return this.domicilios.bajaCasas(d.unidadIds);
  }

  @Post('unidades/:id/baja')
  @HttpCode(200)
  @ApiOkResponse({ type: BajaHechaDto })
  async bajaUnidad(@Param('id', ParseUUIDPipe) id: string): Promise<BajaHechaDto> {
    await this.domicilios.bajaCasas([id], true);
    return { id, calles: 0, edificios: 0, domicilios: 0 };
  }

  /** Qué pasaría al mover o juntar. No guarda nada. */
  @Post('domicilios/mover/vista-previa')
  @HttpCode(200)
  @ApiOkResponse({ type: VistaPreviaMoverDto })
  vistaPrevia(@Body() d: VistaPreviaMoverPedidoDto): Promise<VistaPreviaMoverDto> {
    return this.domicilios.vistaPrevia(d);
  }

  /**
   * Aplica lo que se vio, todo o nada. 409 `DOMICILIOS_CAMBIARON` (`detalles.vistaPrevia`: la nueva), `MISMO_NOMBRE_SIN_CONFIRMAR` (`detalles.coincidencias`),
   * `DOMICILIOS_REPETIDOS` (`detalles.repetidos`) o `DOMICILIOS_SIN_DESTINO` (`detalles.sinDestino`).
   */
  @Post('domicilios/mover')
  @HttpCode(200)
  @ApiOkResponse({ type: MovidoDto })
  mover(@Body() d: MoverPedidoDto): Promise<MovidoDto> {
    return this.domicilios.mover(d);
  }
}

@Module({ controllers: [ConfigurarDomiciliosController], providers: [DomiciliosService] })
export class DomiciliosModule {}
