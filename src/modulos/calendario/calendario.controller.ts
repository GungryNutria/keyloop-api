import { Body, Controller, Get, HttpCode, Module, Post, Put, Query } from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import { Permiso } from '../../comun/decoradores';
import {
  CalendarioDeOtraPrivadaDto, CalendarioDto, CambioCalendarioDto, ConsultaCalendarioDto, GuardarCalendarioDto, VistaPreviaCalendarioDto,
} from './calendario.dto';
import { CalendarioService } from './calendario.service';

@Controller('configuracion/calendario')
export class CalendarioController {
  constructor(private readonly calendario: CalendarioService) {}

  /** SCRUM-92: los días inhábiles y los cortes de la privada activa en el año. Lo leen los tres roles. */
  @Get()
  @Permiso('ticket.cobrar')
  @ApiOkResponse({ type: CalendarioDto })
  leer(@Query() q: ConsultaCalendarioDto): Promise<CalendarioDto> {
    return this.calendario.leer(q.anio);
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

@Module({ controllers: [CalendarioController], providers: [CalendarioService] })
export class CalendarioModule {}
