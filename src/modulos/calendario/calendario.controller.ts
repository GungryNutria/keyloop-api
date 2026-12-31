import { Body, Controller, Get, HttpCode, Module, Post, Put, Query, Res, StreamableFile } from '@nestjs/common';
import { ApiOkResponse, ApiProduces } from '@nestjs/swagger';
import type { Response } from 'express';
import { Permiso } from '../../comun/decoradores';
import {
  CalendarioDeOtraPrivadaDto, CalendarioDto, CambioCalendarioDto, ConsultaCalendarioDto, GuardarCalendarioDto, VistaPreviaCalendarioDto,
} from './calendario.dto';
import { ConfiguracionModule } from '../configuracion/configuracion.controller';
import { CalendarioService } from './calendario.service';

@Controller('configuracion/calendario')
export class CalendarioController {
  constructor(private readonly calendario: CalendarioService) {}

  /** SCRUM-92: los días marcados y los cortes de la privada activa en el año. Lo leen los tres roles. */
  @Get()
  @Permiso('ticket.cobrar')
  @ApiOkResponse({ type: CalendarioDto })
  leer(@Query() q: ConsultaCalendarioDto): Promise<CalendarioDto> {
    return this.calendario.leer(q.anio);
  }

  /** El calendario guardado del año en una hoja carta. Sin activar dice «BORRADOR, sin activar» y enseña los cortes como quedarían al activarlo hoy. */
  @Get('pdf')
  @Permiso('ticket.cobrar')
  @ApiProduces('application/pdf')
  async pdf(@Query() q: ConsultaCalendarioDto, @Res({ passthrough: true }) res: Response): Promise<StreamableFile> {
    const { datos, nombre } = await this.calendario.pdf(q.anio);
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${nombre}"`, 'Cache-Control': 'private, no-store' });
    return new StreamableFile(datos);
  }

  /** Los días de las otras privadas del administrador en el año, para llenar el borrador de esta. Solo salen las que tienen alguno. No copia nada. */
  @Get('otras-privadas')
  @Permiso('config.administrar')
  @ApiOkResponse({ type: [CalendarioDeOtraPrivadaDto] })
  otras(@Query() q: ConsultaCalendarioDto): Promise<CalendarioDeOtraPrivadaDto[]> {
    return this.calendario.otras(q.anio);
  }

  /** Qué cortes cambiarían y a cuántas cuentas que hoy deben les cambia la fecha. No escribe. Los mismos errores que guardar. */
  @Post('vista-previa')
  @HttpCode(200)
  @Permiso('config.administrar')
  @ApiOkResponse({ type: VistaPreviaCalendarioDto })
  vistaPrevia(@Body() dto: CambioCalendarioDto): Promise<VistaPreviaCalendarioDto> {
    return this.calendario.vistaPrevia(dto);
  }

  /**
   * Guarda los días, las notas y, con `activar`, desde cuándo se recorre el corte. Ningún guardado cambia el estado de hoy de nadie. `anio`: el que trae la
   * respuesta. 409 `CALENDARIO_CAMBIO` si alguien guardó antes o si los cortes ya no son los vistos: consulta otra vez y conserva lo marcado.
   * 422 `FECHA_NO_EDITABLE` (hoy, un día pasado o a más de 2 años) o `CORTE_MUY_TARDE` (un corte se recorrería más de 14 días). Repetir una petición cuya
   * respuesta se perdió devuelve lo guardado, sin escribir.
   */
  @Put()
  @Permiso('config.administrar')
  @ApiOkResponse({ type: CalendarioDto })
  guardar(@Query() q: ConsultaCalendarioDto, @Body() dto: GuardarCalendarioDto): Promise<CalendarioDto> {
    return this.calendario.guardar(dto, q.anio);
  }
}

@Module({ imports: [ConfiguracionModule], controllers: [CalendarioController], providers: [CalendarioService] })
export class CalendarioModule {}
