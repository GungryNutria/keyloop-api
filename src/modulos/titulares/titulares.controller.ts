import { Body, Controller, Get, Headers, HttpCode, Module, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiHeader, ApiOkResponse } from '@nestjs/swagger';
import { Permiso } from '../../comun/decoradores';
import { CatalogosModule } from '../catalogos/catalogos.controller';
import {
  AvisosWhatsappDto, BajaDto, CambiarEstadoTagDto, CompletarTitularDto, CompletarVehiculoDto, ConvertirTipoDto, CrearTagDto, CrearTitularDto, CrearVehiculoDto, EditarTagDto, EditarTitularDto, EditarVehiculoDto,
  ConsultaHistorialDto, HistorialTagDto, HistorialTitularDto, NotaTitularDto, ReanudarDto, TagVistaDto, TitularFichaDto, TitularSinTelefonoDto,
} from './titulares.dto';
import { HistorialService } from './historial.service';
import { TitularesService } from './titulares.service';

@Controller('titulares')
export class TitularesController {
  constructor(private readonly titulares: TitularesService, private readonly historial: HistorialService) {}

  /**
   * Sin TAGs o con TAGs sin cobro; los TAGs que se cobran se dan de alta en `POST /tickets` (REQ-54). `Idempotency-Key` opcional (hasta 100
   * caracteres, si no 400): la misma llave en la misma privada devuelve la ficha ya creada sin dar de alta otra; sin cabecera funciona como siempre.
   * 409 `SOLICITUD_EN_CURSO` si otra petición con la misma llave está a medias.
   */
  @Post()
  @Permiso('titular.alta')
  @ApiOkResponse({ type: TitularFichaDto })
  @ApiHeader({ name: 'Idempotency-Key', required: false, description: 'Opcional, hasta 100 caracteres: la misma llave devuelve la ficha ya creada.' })
  crear(@Body() d: CrearTitularDto, @Headers('idempotency-key') llave: string | undefined): Promise<TitularFichaDto> {
    return this.titulares.crear(d, llave);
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

  /** Spec 004: la nota visible al cobrar la escribe cualquier rol; `""` o `null` la borran. 409 `TITULAR_EN_BAJA`. */
  @Put(':id/nota')
  @Permiso('titular.nota')
  @ApiOkResponse({ type: TitularFichaDto })
  nota(@Param('id', ParseUUIDPipe) id: string, @Body() d: NotaTitularDto): Promise<TitularFichaDto> {
    return this.titulares.nota(id, d);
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

  @Post(':id/tags')
  @Permiso('titular.alta')
  @ApiOkResponse({ type: TitularFichaDto })
  crearTag(@Param('id', ParseUUIDPipe) id: string, @Body() d: CrearTagDto): Promise<TitularFichaDto> {
    return this.titulares.crearTag(id, d);
  }
}

@Controller('vehiculos')
export class VehiculosController {
  constructor(private readonly titulares: TitularesService) {}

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

@Module({ imports: [CatalogosModule], controllers: [TitularesController, VehiculosController, TagsController], providers: [TitularesService, HistorialService], exports: [TitularesService] })
export class TitularesModule {}
