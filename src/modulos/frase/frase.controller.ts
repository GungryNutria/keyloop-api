import { Body, Controller, Get, HttpCode, Module, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiUnprocessableEntityResponse } from '@nestjs/swagger';
import { ErrorApi } from '../../comun/error-api';
import { Frase } from '../../comun/decoradores';
import { fraseValida } from '../../core/frase';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { FraseDb } from '../../db/frase';
import { FraseDelDiaDto, FraseRegistradaDto, RegistrarFraseDto } from './frase.dto';

/** La frase del día (spec 056, E5): la misma para todas las privadas. El tope del cuerpo y las cabeceras están en `app.ts`. */
@Controller('frase-del-dia')
export class FraseController {
  constructor(private readonly contexto: ContextoSolicitud, private readonly db: FraseDb) {}

  /** La de hoy, con sesión del panel y para los tres roles. */
  @Get()
  @ApiOkResponse({ type: FraseDelDiaDto })
  async leer(): Promise<FraseDelDiaDto> {
    const [f]: FraseDelDiaDto[] = await this.contexto.manager().query(
      `SELECT d.hoy::text AS fecha, f.texto FROM (SELECT (now() AT TIME ZONE 'America/Mexico_City')::date AS hoy) d
       LEFT JOIN frases_dia f ON f.fecha = d.hoy AND f.retirada_en IS NULL`,
    );
    return f;
  }

  /**
   * La manda la tarea programada con su llave (`Authorization: Bearer`), sin sesión. Gana la primera del día. 404 si no está configurada; 401 sin una llave
   * buena; 429 `DEMASIADOS_INTENTOS` (`detalles.reintentarEn`, en segundos) con muchas llaves malas de una misma red.
   */
  @Put()
  @HttpCode(200)
  @Frase()
  @ApiBearerAuth()
  @ApiOkResponse({ type: FraseRegistradaDto })
  @ApiUnprocessableEntityResponse({ description: '`FRASE_INVALIDA`: no cumple el largo o trae algo fuera de la lista permitida.' })
  registrar(@Body() d: RegistrarFraseDto): Promise<FraseRegistradaDto> {
    if (!fraseValida(d.texto)) {
      throw new ErrorApi(422, 'FRASE_INVALIDA', 'La frase debe tener de 10 a 120 caracteres en una sola línea, sin enlaces, comillas rectas ni símbolos especiales.');
    }
    return this.db.registrar(d.texto);
  }
}

@Module({ controllers: [FraseController] })
export class FraseModule {}
