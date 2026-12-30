import { Body, Controller, Get, HttpCode, Module, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import { Permiso } from '../../comun/decoradores';
import { AltasEnEsperaModule } from '../altas-en-espera/altas-en-espera.controller';
import { CatalogosModule } from '../catalogos/catalogos.controller';
import {
  AvisosWhatsappDto, BajaDto, CambiarEstadoTagDto, CompletarTitularDto, CompletarVehiculoDto, ConvertirTipoDto, CrearVehiculoDto, DatosFiscalesDto, EditarTagDto, EditarTitularDto, EditarVehiculoDto,
  ConsultaHistorialDto, HistorialTagDto, HistorialTitularDto, NotaTitularDto, ReanudarDto, TagVistaDto, TitularFichaDto, TitularSinTelefonoDto,
} from './titulares.dto';
import { HistorialService } from './historial.service';
import { ConsultaTitularesDto, PaginaTitularesDto } from './lista-titulares.dto';
import { ListaTitularesService } from './lista-titulares.service';
import { TitularesService } from './titulares.service';

/** Las altas (`POST /titulares` y `POST /titulares/:id/tags`) están en `cobro/altas.controller.ts`: pueden emitir un ticket (spec 042). */
@Controller('titulares')
export class TitularesController {
  constructor(private readonly titulares: TitularesService, private readonly historial: HistorialService, private readonly lista: ListaTitularesService) {}

  /** Spec 056: la lista de Caja. Los titulares activos de la privada activa, por páginas, con el estado de pago de sus TAGs y sin datos de contacto. */
  @Get()
  @Permiso('ticket.cobrar')
  @ApiOkResponse({ type: PaginaTitularesDto })
  listar(@Query() q: ConsultaTitularesDto): Promise<PaginaTitularesDto> {
    return this.lista.listar(q);
  }

  /** Los titulares activos de la privada con el teléfono provisional, por tipo, unidad y nombre (REQ-16). Va antes de `:id`. */
  @Get('sin-telefono')
  @Permiso('reporte.sinTelefono')
  @ApiOkResponse({ type: TitularSinTelefonoDto, isArray: true })
  sinTelefono(): Promise<TitularSinTelefonoDto[]> {
    return this.titulares.sinTelefono();
  }

  @Get(':id')
  @Permiso('ticket.cobrar')
  @ApiOkResponse({ type: TitularFichaDto })
  ficha(@Param('id', ParseUUIDPipe) id: string): Promise<TitularFichaDto> {
    return this.titulares.ficha(id);
  }

  /** REQ-47: supervisor y administrador. Del más reciente al más antiguo; `tipo` filtra. */
  @Get(':id/historial')
  @Permiso('bitacora.ver')
  @ApiOkResponse({ type: HistorialTitularDto })
  historialDe(@Param('id', ParseUUIDPipe) id: string, @Query() q: ConsultaHistorialDto): Promise<HistorialTitularDto> {
    return this.historial.listar(id, q);
  }

  /** Con `visto`, 409 `TITULAR_CAMBIO` si otra persona cambió lo que se manda. */
  @Patch(':id')
  @Permiso('titular.editar')
  @ApiOkResponse({ type: TitularFichaDto })
  editar(@Param('id', ParseUUIDPipe) id: string, @Body() d: EditarTitularDto): Promise<TitularFichaDto> {
    return this.titulares.editar(id, d);
  }

  /** Solo escribe datos que hoy están vacíos (REQ-129); si alguno ya tenía valor, 409 `DATO_YA_CAPTURADO` y no se escribe nada. */
  @Post(':id/completar')
  @HttpCode(200)
  @Permiso('titular.completar')
  @ApiOkResponse({ type: TitularFichaDto })
  completar(@Param('id', ParseUUIDPipe) id: string, @Body() d: CompletarTitularDto): Promise<TitularFichaDto> {
    return this.titulares.completar(id, d);
  }

  /** Spec 004: la nota visible al cobrar la escribe cualquier rol; `""` o `null` la borran. 409 `TITULAR_EN_BAJA` o, con `visto`, `TITULAR_CAMBIO`. */
  @Put(':id/nota')
  @Permiso('titular.nota')
  @ApiOkResponse({ type: TitularFichaDto })
  nota(@Param('id', ParseUUIDPipe) id: string, @Body() d: NotaTitularDto): Promise<TitularFichaDto> {
    return this.titulares.nota(id, d);
  }

  /**
   * Spec 044: agrega o corrige los datos de facturación (uno solo por titular). Los tres roles agregan; corregir los que ya están es de supervisor y
   * administrador (403 `SIN_PERMISO`). 422 `FACTURA_NO_DISPONIBLE` si no es residente ni proveedor; 409 `TITULAR_EN_BAJA`. Los tickets ya cobrados no cambian.
   */
  @Put(':id/datos-fiscales')
  @Permiso('fiscales.capturar')
  @ApiOkResponse({ type: TitularFichaDto })
  datosFiscales(@Param('id', ParseUUIDPipe) id: string, @Body() d: DatosFiscalesDto): Promise<TitularFichaDto> {
    return this.titulares.guardarFiscales(id, d);
  }

  /** Spec 021 (AC-13): consentimiento de avisos de pago por WhatsApp; vale para el celular de hoy. 422 `SIN_CELULAR`, 409 `TITULAR_EN_BAJA`. */
  @Put(':id/avisos-whatsapp')
  @Permiso('titular.avisos')
  @ApiOkResponse({ type: TitularFichaDto })
  async avisosWhatsapp(@Param('id', ParseUUIDPipe) id: string, @Body() d: AvisosWhatsappDto): Promise<TitularFichaDto> {
    await this.titulares.avisosWhatsapp(id, d.acepta);
    return this.titulares.ficha(id);
  }

  /**
   * Spec 031: la caja restablece el portal del residente (olvidó su contraseña). Borra su cuenta del portal y cierra sus sesiones; la próxima
   * vez entra como primera vez. La cuenta es una por celular: se restablece para todas las privadas donde está. Queda en la bitácora de la
   * privada activa. 404 si el titular no es de la privada activa, 409 `TITULAR_EN_BAJA`, 422 `SIN_CELULAR`, 409 `PORTAL_SIN_ACTIVAR`
   * (no tiene cuenta, ya la restablecieron, el titular no es residente o el portal está apagado).
   */
  @Post(':id/portal/restablecer')
  @HttpCode(200)
  @Permiso('titular.portal')
  @ApiOkResponse({ type: TitularFichaDto })
  restablecerPortal(@Param('id', ParseUUIDPipe) id: string): Promise<TitularFichaDto> {
    return this.titulares.restablecerPortal(id);
  }

  @Post(':id/baja')
  @HttpCode(200)
  @Permiso('titular.editar')
  @ApiOkResponse({ type: TitularFichaDto })
  baja(@Param('id', ParseUUIDPipe) id: string, @Body() d: BajaDto): Promise<TitularFichaDto> {
    return this.titulares.baja(id, d);
  }

  /**
   * Spec 005: solo el administrador cambia el tipo, con motivo. Sus TAGs pasan a cobrarse o dejan de cobrarse según el tipo
   * nuevo sin tocar lo pagado. 409 `TITULAR_EN_BAJA`; 422 `TIPO_SIN_CAMBIO` o `MOTIVO_REQUERIDO`; 400 `VALIDACION`.
   */
  @Post(':id/tipo')
  @HttpCode(200)
  @Permiso('titular.convertir')
  @ApiOkResponse({ type: TitularFichaDto })
  convertirTipo(@Param('id', ParseUUIDPipe) id: string, @Body() d: ConvertirTipoDto): Promise<TitularFichaDto> {
    return this.titulares.convertirTipo(id, d);
  }

  @Post(':id/vehiculos')
  @Permiso('titular.alta')
  @ApiOkResponse({ type: TitularFichaDto })
  crearVehiculo(@Param('id', ParseUUIDPipe) id: string, @Body() d: CrearVehiculoDto): Promise<TitularFichaDto> {
    return this.titulares.crearVehiculo(id, d);
  }
}

@Controller('vehiculos')
export class VehiculosController {
  constructor(private readonly titulares: TitularesService) {}

  /** Con `visto`, 409 `TITULAR_CAMBIO` si otra persona cambió lo que se manda. */
  @Patch(':id')
  @Permiso('titular.editar')
  @ApiOkResponse({ type: TitularFichaDto })
  editar(@Param('id', ParseUUIDPipe) id: string, @Body() d: EditarVehiculoDto): Promise<TitularFichaDto> {
    return this.titulares.editarVehiculo(id, d);
  }

  /** Completa la marca o las placas vacías (REQ-129); lo que ya tiene valor da 409 `DATO_YA_CAPTURADO`. */
  @Post(':id/completar')
  @HttpCode(200)
  @Permiso('titular.completar')
  @ApiOkResponse({ type: TitularFichaDto })
  completar(@Param('id', ParseUUIDPipe) id: string, @Body() d: CompletarVehiculoDto): Promise<TitularFichaDto> {
    return this.titulares.completarVehiculo(id, d);
  }
}

/** No hay ninguna ruta que escriba el estado de cobranza (REQ-99): se calcula al leer. */
@Controller('tags')
export class TagsController {
  constructor(private readonly titulares: TitularesService) {}

  /** Con `visto`, 409 `TITULAR_CAMBIO` si otra persona cambió lo que se manda. */
  @Patch(':id')
  @Permiso('titular.editar')
  @ApiOkResponse({ type: TitularFichaDto })
  editar(@Param('id', ParseUUIDPipe) id: string, @Body() d: EditarTagDto): Promise<TitularFichaDto> {
    return this.titulares.editarTag(id, d);
  }

  @Post(':id/estado')
  @HttpCode(200)
  @Permiso('tag.estadoAdmin')
  @ApiOkResponse({ type: TagVistaDto })
  estado(@Param('id', ParseUUIDPipe) id: string, @Body() d: CambiarEstadoTagDto): Promise<TagVistaDto> {
    return this.titulares.cambiarEstado(id, d);
  }

  /** Spec 036 (M1): reanuda sin cobrar un TAG suspendido cuyo mes en curso ya está pagado (`SuspendidoDto.pagadoAlReanudar`). Ver `ReanudarDto`. */
  @Post(':id/reanudar')
  @HttpCode(200)
  @Permiso('tag.reanudar')
  @ApiOkResponse({ type: TagVistaDto })
  reanudar(@Param('id', ParseUUIDPipe) id: string, @Body() d: ReanudarDto): Promise<TagVistaDto> {
    return this.titulares.reanudarDirecto(id, d);
  }

  @Get(':id/historial')
  @Permiso('tag.estadoAdmin')
  @ApiOkResponse({ type: [HistorialTagDto] })
  historial(@Param('id', ParseUUIDPipe) id: string): Promise<HistorialTagDto[]> {
    return this.titulares.historial(id);
  }
}

@Module({ imports: [CatalogosModule, AltasEnEsperaModule], controllers: [TitularesController, VehiculosController, TagsController], providers: [TitularesService, HistorialService, ListaTitularesService], exports: [TitularesService] })
export class TitularesModule {}
