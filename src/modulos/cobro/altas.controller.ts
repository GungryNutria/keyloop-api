import { Body, Controller, Headers, Injectable, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiHeader, ApiOkResponse } from '@nestjs/swagger';
import { createHash, randomUUID } from 'node:crypto';
import { Permiso } from '../../comun/decoradores';
import { ErrorApi } from '../../comun/error-api';
import { CrearTagDto, CrearTitularDto, TitularFichaDto } from '../titulares/titulares.dto';
import { EntregaConTicket, TitularesService } from '../titulares/titulares.service';
import { CobroService } from './cobro.service';
import { TicketsService } from './tickets.service';

/** La llave del ticket que emite un alta: `<prefijo>:<llave>`; si no cabe en los 100 caracteres de una llave, su huella. */
const llaveDelTicket = (prefijo: string, llave: string | undefined): string => {
  const k = `${prefijo}:${llave ?? randomUUID()}`;
  return k.length <= 100 ? k : `huella:${createHash('sha256').update(k).digest('hex')}`;
};

/**
 * Las altas directas de `/titulares` (spec 042). Vive en el módulo del cobro porque entregar un TAG a quien no paga mensualidad emite su ticket, en
 * $0, por el mismo camino que la caja: con folio, inventario, bitácora y candados. La respuesta no cambia: la ficha.
 */
@Injectable()
export class AltasService {
  constructor(
    private readonly titulares: TitularesService,
    private readonly cobro: CobroService,
    private readonly tickets: TicketsService,
  ) {}

  async crear(d: CrearTitularDto, llave: string | undefined): Promise<TitularFichaDto> {
    const { tags, vehiculos, ...titular } = d;
    return this.conEntrega(() => this.titulares.crear(d, llave), () => this.entregar({ alta: { titular, tags: tags ?? [], vehiculos } }, llaveDelTicket('alta', llave), llave ?? null));
  }

  async agregarTag(titularId: string, d: CrearTagDto, llave: string | undefined): Promise<TitularFichaDto> {
    if (llave !== undefined && (llave.trim() === '' || llave.length > 100)) {
      throw new ErrorApi(400, 'VALIDACION', 'Hay datos inválidos en la solicitud.', { campos: [{ campo: 'Idempotency-Key', codigo: 'invalido', mensaje: 'La cabecera Idempotency-Key debe tener de 1 a 100 caracteres.' }] });
    }
    return this.conEntrega(
      () => this.titulares.crearTag(titularId, d),
      () => this.entregar({ titularId, alta: { tags: [{ numero: d.numero, ...(d.vehiculoId ? { vehiculoId: d.vehiculoId } : {}) }] } }, llaveDelTicket(`tag:${titularId}`, llave), null),
    );
  }

  /** El alta de siempre o, si resulta que entrega un TAG sin mensualidad (`EntregaConTicket`, antes de escribir), la misma como ticket. */
  private async conEntrega(alta: () => Promise<TitularFichaDto>, entrega: () => Promise<TitularFichaDto>): Promise<TitularFichaDto> {
    try {
      return await alta();
    } catch (e) {
      if (!(e instanceof EntregaConTicket)) throw e;
    }
    return entrega();
  }

  private async entregar(borrador: Pick<Parameters<CobroService['crear']>[0], 'alta' | 'titularId'>, llave: string, llaveTitular: string | null): Promise<TitularFichaDto> {
    await this.titulares.exigirTarifa();
    const t = await this.cobro.crear({ ...borrador, renglones: [], metodo: 'efectivo', totalEsperadoCentavos: 0 }, llave, llaveTitular);
    return this.titulares.ficha(borrador.titularId ?? (await this.tickets.detalle(t.id)).titular.id);
  }
}

@Controller('titulares')
export class AltasController {
  constructor(private readonly altas: AltasService) {}

  /**
   * Sin TAGs o con TAGs sin cobro; los TAGs que se cobran se dan de alta en `POST /tickets` (REQ-54). `Idempotency-Key` opcional (hasta 100
   * caracteres, si no 400): la misma llave en la misma privada devuelve la ficha ya creada sin dar de alta otra; sin cabecera funciona como siempre.
   * 409 `SOLICITUD_EN_CURSO` si otra petición con la misma llave está a medias. Spec 042: con TAGs, una visita o un especial sin mensualidad deja
   * además su ticket de entrega en $0, con folio (sale en `ultimosTickets`); para cobrarle el plástico o un porta TAG va `POST /tickets`.
   */
  @Post()
  @Permiso('titular.alta')
  @ApiOkResponse({ type: TitularFichaDto })
  @ApiHeader({ name: 'Idempotency-Key', required: false, description: 'Opcional, hasta 100 caracteres: la misma llave devuelve la ficha ya creada.' })
  crear(@Body() d: CrearTitularDto, @Headers('idempotency-key') llave: string | undefined): Promise<TitularFichaDto> {
    return this.altas.crear(d, llave);
  }

  /** Spec 042: a quien no paga mensualidad le deja su ticket de entrega en $0. `Idempotency-Key` opcional: la misma llave no entrega ni emite otra vez. */
  @Post(':id/tags')
  @Permiso('titular.alta')
  @ApiOkResponse({ type: TitularFichaDto })
  @ApiHeader({ name: 'Idempotency-Key', required: false, description: 'Opcional, hasta 100 caracteres; solo cuenta si se emite un ticket de entrega.' })
  crearTag(@Param('id', ParseUUIDPipe) id: string, @Body() d: CrearTagDto, @Headers('idempotency-key') llave: string | undefined): Promise<TitularFichaDto> {
    return this.altas.agregarTag(id, d, llave);
  }
}
