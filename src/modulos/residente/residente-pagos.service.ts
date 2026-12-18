import { Injectable } from '@nestjs/common';
import { In } from 'typeorm';
import { ErrorApi } from '../../comun/error-api';
import type { TitularResidente } from '../../db/acceso-residente';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { Privada, Ticket, Titular } from '../../db/entidades';
import type { MetodoDto } from '../cobro/cobro.dto';
import { CobroService } from '../cobro/cobro.service';
import { PdfService } from '../cobro/pdf/pdf.service';
import type { FormatoTicket } from '../cobro/pdf/ticket-imprimible';
import { adeudoDeVista, borradorDeAdeudo } from './adeudo';
import type { AdeudoResidenteDto, ConsultaTicketsResidenteDto, PaginaTicketsResidenteDto, TicketResidenteDto } from './residente-pagos.dto';

const NO_ENCONTRADO = () => new ErrorApi(404, 'NO_ENCONTRADO', 'No se encontró lo que buscas.');
/** Los tickets que ve el residente: los cobrados y los anulados (no los `en_espera` ni los `descartado`). */
const VISIBLES = ['vigente', 'anulado'];

/**
 * Adeudo, tickets y PDF del residente (spec 020, F1). Primero lee con su propia RLS (solo ve a su titular y sus tickets) y de esas filas
 * saca los ids; la cuenta del adeudo y el PDF, que leen tarifas, ciclos y usuarios, corren en el contexto de sistema de solo lectura.
 */
@Injectable()
export class ResidentePagosService {
  constructor(
    private readonly contexto: ContextoSolicitud,
    private readonly cobro: CobroService,
    private readonly pdfs: PdfService,
  ) {}

  private get m() {
    return this.contexto.manager();
  }
  private get titularId(): string {
    return (this.contexto.sesionResidente().titular as TitularResidente).id;
  }

  /** Lo que debe hoy, con la misma cuenta que la caja (propuesta + vista previa); nunca anualidad. */
  async adeudo(): Promise<AdeudoResidenteDto> {
    const t = await this.m.findOneBy(Titular, { id: this.titularId });
    if (!t) throw NO_ENCONTRADO();
    const p = await this.m.findOneByOrFail(Privada, { id: t.privadaId });
    return this.contexto.ejecutarSistema(this.m, { empresaId: t.empresaId, privadaId: t.privadaId }, async () => {
      const borrador = borradorDeAdeudo(await this.cobro.propuesta(t.id), p.metodoPagoOmision as MetodoDto);
      return adeudoDeVista(borrador ? await this.cobro.vistaPrevia(borrador) : null);
    });
  }

  async tickets(q: ConsultaTicketsResidenteDto): Promise<PaginaTicketsResidenteDto> {
    const pagina = q.pagina ?? 1;
    const tamano = q.tamano ?? 20;
    const [filas, cantidad] = await this.m.findAndCount(Ticket, {
      where: { titularId: this.titularId, estado: In(VISIBLES) },
      order: { creadoEn: 'DESC', id: 'DESC' },
      skip: (pagina - 1) * tamano,
      take: tamano,
    });
    const items = filas.map((t): TicketResidenteDto => ({
      id: t.id, folio: t.folio as number, estado: t.estado as TicketResidenteDto['estado'], fecha: t.creadoEn.toISOString(), metodo: t.metodo, totalCentavos: t.totalCentavos,
    }));
    return { items, cantidad, pagina, tamano };
  }

  /** El mismo PDF que reimprime la caja. Un ticket ajeno (la RLS no lo deja ver), en espera o descartado responde 404. */
  async pdf(id: string, formato: FormatoTicket): Promise<{ datos: Buffer; folio: number | null }> {
    const t = await this.m.findOneBy(Ticket, { id, titularId: this.titularId });
    if (!t || !VISIBLES.includes(t.estado)) throw NO_ENCONTRADO();
    return this.contexto.ejecutarSistema(this.m, { empresaId: t.empresaId, privadaId: t.privadaId }, () => this.pdfs.pdf(t.id, formato));
  }
}
