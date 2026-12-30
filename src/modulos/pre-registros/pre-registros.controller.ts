import { Body, Controller, Delete, Get, HttpCode, Module, Param, ParseUUIDPipe, Post, Put, Res, StreamableFile } from '@nestjs/common';
import { ApiBadGatewayResponse, ApiCreatedResponse, ApiOkResponse, ApiProduces, ApiTooManyRequestsResponse } from '@nestjs/swagger';
import type { Response } from 'express';
import type { Config } from '../../comun/config';
import { ENVIADOR_CORREO, type EnviadorCorreo, enviarCorreo } from '../../comun/correo';
import { Permiso, Sesion, SinTransaccion } from '../../comun/decoradores';
import type { SesionActual } from '../../comun/sesion';
import { CONFIG } from '../../db/db.module';
import { AltasEnEsperaModule } from '../altas-en-espera/altas-en-espera.controller';
import { DocumentosAltaDto } from '../altas-en-espera/altas-en-espera.dto';
import { DocumentosModule } from '../documentos/documentos.controller';
import { entregarArchivo } from '../documentos/entrega';
import { FirmasModule } from '../firmas/firmas.controller';
import { TitularesModule } from '../titulares/titulares.controller';
import { CorreoPreRegistroDto, CrearPreRegistroDto, EnviarCorreoPreRegistroDto, EstadoPreRegistroDto, GuardarPreRegistroDto, PreRegistroCreadoDto, PreRegistroRetomadoDto, RetomarPreRegistroDto } from './pre-registros.dto';
import { PreRegistrosService } from './pre-registros.service';
import { RegistroController, RegistroRecibe } from './registro.controller';
import { RegistroPublicoService } from './registro-publico.service';
import { RegistroService } from './registro.service';

/**
 * Pre-registro por el residente (spec 051), en la caja: los tres roles. La caja da un QR, la persona llena su alta en su celular y recibe un código de 6
 * dígitos, y la caja la retoma con él. Con el `id` como `altaId` se sube, se reemplaza, se quita y se firma en `/altas-en-espera/:altaId/…`, y se registra
 * con `documentosAlta` en `POST /titulares` o `POST /tickets`; ahí el aviso y el reglamento se exigen siempre.
 * Lo tiene una sola sesión a la vez: las rutas que leen o cambian lo capturado, y registrar, responden 409 `PRE_REGISTRO_PERDIDO` a las demás, con
 * `detalles { motivo: 'OTRA_CAJA' | 'OTRA_SESION' | 'SIN_TOMAR', tomadoPor: { nombre } | null, desde }`.
 * Comunes: 404 `NO_ENCONTRADO` (también si el id es de un alta de la caja); 409 `DOCUMENTOS_APAGADOS`, `ALTA_YA_REGISTRADA` (`detalles.titularId`); 410
 * `ALTA_VENCIDA` (venció o se canceló); 429 `DEMASIADOS_INTENTOS` (`detalles.reintentarEn`, en segundos).
 */
@Controller('pre-registros')
@Permiso('titular.alta')
export class PreRegistrosController {
  constructor(private readonly preRegistros: PreRegistrosService) {}

  /** Dura 48 horas. El `token` sale solo aquí y en `/enlace`. 404 si la unidad no es de la privada; 429 después de 30 QR por usuario en una hora. */
  @Post()
  @SinTransaccion()
  @ApiCreatedResponse({ type: PreRegistroCreadoDto })
  crear(@Sesion() s: SesionActual, @Body() d: CrearPreRegistroDto): Promise<PreRegistroCreadoDto> {
    return this.preRegistros.crear(s, d);
  }

  /**
   * Esta sesión lo toma y recibe todo lo capturado. 404 `CODIGO_NO_SIRVE`, igual para uno equivocado, vencido, usado, cancelado o de otra privada. 409
   * `PRE_REGISTRO_TOMADO` (`detalles { por: { nombre }, desde }`) si lo tiene otro usuario y no llegó `tomar: true`. 429 con 5 códigos que no sirven por
   * usuario en 10 minutos, o 60 por privada en una hora.
   */
  @Post('retomar')
  @HttpCode(200)
  @SinTransaccion()
  @ApiOkResponse({ type: PreRegistroRetomadoDto })
  retomar(@Sesion() s: SesionActual, @Body() d: RetomarPreRegistroDto): Promise<PreRegistroRetomadoDto> {
    return this.preRegistros.retomar(s, d);
  }

  /** Cómo va; no hace falta tenerlo tomado. Basta consultarlo cada 5 segundos. */
  @Get(':id')
  @ApiOkResponse({ type: EstadoPreRegistroDto })
  estado(@Param('id', ParseUUIDPipe) id: string): Promise<EstadoPreRegistroDto> {
    return this.preRegistros.estado(id);
  }

  /** Otro QR: el anterior deja de servir, lo guardado se conserva y no se alarga. 409 `PRE_REGISTRO_TERMINADO` si la persona ya tiene su código. */
  @Post(':id/enlace')
  @SinTransaccion()
  @ApiCreatedResponse({ type: PreRegistroCreadoDto })
  renovar(@Sesion() s: SesionActual, @Param('id', ParseUUIDPipe) id: string): Promise<PreRegistroCreadoDto> {
    return this.preRegistros.renovar(s, id);
  }

  /**
   * Manda por correo el enlace del QR que está en pantalla; el QR sigue sirviendo y se puede repetir. Con `correoDisponible: false` responde 404.
   * 400 `VALIDACION`. 409 `PRE_REGISTRO_TERMINADO` si la persona ya tiene su código. 410 `ENLACE_NO_VIGENTE` si el `token` ya no es el del enlace vivo
   * (hubo otro QR). 429 `CORREOS_AGOTADOS` después de 3 envíos del pre-registro; 429 `CORREO_DIRECCION_LIMITE` con 5 a una misma
   * dirección en 24 horas; 429 `DEMASIADOS_INTENTOS` con 30 intentos por usuario en una hora. 502 `CORREO_NO_ENVIADO` si no se confirmó el envío: no
   * asegura que no haya llegado.
   */
  @Post(':id/correo')
  @HttpCode(200)
  @SinTransaccion()
  @ApiOkResponse({ type: CorreoPreRegistroDto })
  @ApiTooManyRequestsResponse({ description: '`CORREOS_AGOTADOS`: 3 envíos del pre-registro. `CORREO_DIRECCION_LIMITE`: 5 a esa dirección en 24 horas. `DEMASIADOS_INTENTOS`: 30 por usuario en una hora. Todos con `detalles.reintentarEn`.' })
  @ApiBadGatewayResponse({ description: '`CORREO_NO_ENVIADO`: no se confirmó el envío (no asegura que no haya llegado). El QR sigue sirviendo.' })
  correo(@Sesion() s: SesionActual, @Param('id', ParseUUIDPipe) id: string, @Body() d: EnviarCorreoPreRegistroDto): Promise<CorreoPreRegistroDto> {
    return this.preRegistros.enviarCorreo(s, id, d);
  }

  /** Guarda lo que la caja corrigió. La respuesta trae lo que falta: si cambió el nombre o la unidad, hay que firmar otra vez (`DATOS_CAMBIARON`). */
  @Put(':id')
  @ApiOkResponse({ type: DocumentosAltaDto })
  guardar(@Param('id', ParseUUIDPipe) id: string, @Body() d: GuardarPreRegistroDto): Promise<DocumentosAltaDto> {
    return this.preRegistros.guardar(id, d);
  }

  /** Lo cancela: el QR y el código dejan de servir y sus datos se borran en el momento; los archivos y las firmas, en la siguiente purga (hasta 1 hora). */
  @Delete(':id')
  @HttpCode(204)
  cancelar(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.preRegistros.cancelar(id);
  }

  /** Lo suelta con todo lo guardado y el mismo código. Si esta sesión no lo tiene, no hace nada. */
  @Delete(':id/toma')
  @HttpCode(204)
  soltar(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.preRegistros.soltar(id);
  }

  /** Abre un documento subido (lo firmado no: 404) del pre-registro que esta sesión tiene tomado. Queda en la bitácora. 503 `ALMACEN_NO_DISPONIBLE`. */
  @Get(':id/documentos/:documentoId/archivo')
  @Permiso('preRegistro.abrirDocumento')
  @SinTransaccion()
  @ApiProduces('application/pdf')
  async archivo(@Sesion() s: SesionActual, @Param('id', ParseUUIDPipe) id: string, @Param('documentoId', ParseUUIDPipe) documentoId: string, @Res({ passthrough: true }) res: Response): Promise<StreamableFile> {
    return entregarArchivo(res, await this.preRegistros.abrir(s, id, documentoId));
  }
}

@Module({ imports: [AltasEnEsperaModule, DocumentosModule, FirmasModule, TitularesModule], controllers: [PreRegistrosController, RegistroController], providers: [
  PreRegistrosService, RegistroService, RegistroPublicoService, RegistroRecibe,
  // Nulo con `CORREO_MODO=apagado`: de ahí sale `correoDisponible`.
  { provide: ENVIADOR_CORREO, inject: [CONFIG], useFactory: ({ correo }: Config): EnviadorCorreo | null => (correo ? (m) => enviarCorreo(correo, m) : null) },
], exports: [RegistroService] })
export class PreRegistrosModule {}
