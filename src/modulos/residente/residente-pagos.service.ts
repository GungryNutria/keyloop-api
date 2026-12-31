import { Inject, Injectable } from '@nestjs/common';
import { In } from 'typeorm';
import type { Config } from '../../comun/config';
import { ErrorApi } from '../../comun/error-api';
import { hoyEnZona } from '../../comun/hoy';
import type { TitularResidente } from '../../db/acceso-residente';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { CONFIG } from '../../db/db.module';
import { PagosDb } from '../../db/pagos';
import { Privada, Tag, Ticket, Titular, Unidad } from '../../db/entidades';
import { calendarioDe } from '../calendario/calendario';
import type { MetodoDto } from '../cobro/cobro.dto';
import { CobroService } from '../cobro/cobro.service';
import { PdfService } from '../cobro/pdf/pdf.service';
import type { FormatoTicket } from '../cobro/pdf/ticket-imprimible';
import { adeudoDeVista, borradorDeAdeudo } from './adeudo';
import { ultimoDiaPago } from './limite-pago';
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
    private readonly pagosDb: PagosDb,
    @Inject(CONFIG) private readonly config: Config,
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
    // Con su RLS: sus TAGs y su casa, para la fecha límite de pago de cada concepto (D1 del Chief).
    const [tags, unidad] = await Promise.all([this.m.find(Tag, { where: { titularId: t.id } }), t.unidadId ? this.m.findOneBy(Unidad, { id: t.unidadId }) : null]);
    const reglas = { hoy: hoyEnZona(p.zonaHoraria, this.config.keyloopHoy), mesesGracia: p.mesesGracia, diasAviso: p.diasAviso, diaInicio: p.diaInicioPeriodo, diasParaPagar: p.diasParaPagar, calendario: await calendarioDe(this.m, p.id) };
    return this.contexto.ejecutarSistema(this.m, { empresaId: t.empresaId, privadaId: t.privadaId }, async () => {
      const propuesta = await this.cobro.propuesta(t.id);
      const borrador = borradorDeAdeudo(propuesta, p.metodoPagoOmision as MetodoDto);
      const enRevision = [
        ...propuesta.avisos.filter((a) => a.motivo === 'ANULACION_PENDIENTE').map((a) => ({ numero: a.numero, unidad: null, motivo: 'ANULACION_PENDIENTE' as const })),
        ...(propuesta.casaPorAutorizar ? [{ numero: null, unidad: propuesta.casaPorAutorizar.clave, motivo: 'ANULACION_PENDIENTE' as const }] : []),
      ];
      const adeudo = adeudoDeVista(borrador ? await this.cobro.vistaPrevia(borrador) : null, (tagId) => {
        // El estado es el de la propuesta (con la capa de reanudación); la fecha, la de la vista del residente.
        const tag = tagId ? tags.find((x) => x.id === tagId) : undefined;
        const estado = (tagId ? propuesta.renglones.find((x) => x.tagId === tagId)?.estadoActual : propuesta.cuotaCasa?.estadoActual) as 'MOROSO' | 'SUSPENDER' | 'SIN_PAGO';
        const fuente = tag ? { pagadoHasta: tag.pagadoHasta, sinCobro: tag.sinCobro, reanudado: tag.reanudadoPeriodo } : unidad ? { pagadoHasta: unidad.pagadoHasta, sinCobro: false, reanudado: unidad.reanudadaPeriodo } : null;
        return { estadoCobranza: estado, ultimoDiaPago: estado === 'MOROSO' && fuente ? ultimoDiaPago(fuente, reglas) : null };
      });
      return enRevision.length > 0 ? { ...adeudo, enRevision } : adeudo;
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
    const medios = await this.pagosDb.mediosDeTickets(this.m, filas.map((t) => t.id));
    const items = filas.map((t): TicketResidenteDto => ({
      id: t.id, folio: t.folio as number, estado: t.estado as TicketResidenteDto['estado'], fecha: t.creadoEn.toISOString(), metodo: t.metodo, totalCentavos: t.totalCentavos, cargoServicioCentavos: t.cargoServicioCentavos, medio: medios.get(t.id) ?? null,
    }));
    return { items, cantidad, pagina, tamano };
  }

  /** El PDF de la caja en su variante del residente: sin el cajero ni el motivo de la anulación (decisión del Chief). Un ticket ajeno (la RLS no lo deja ver), en espera o descartado responde 404. */
  async pdf(id: string, formato: FormatoTicket): Promise<{ datos: Buffer; folio: number | null }> {
    const t = await this.m.findOneBy(Ticket, { id, titularId: this.titularId });
    if (!t || !VISIBLES.includes(t.estado)) throw NO_ENCONTRADO();
    return this.contexto.ejecutarSistema(this.m, { empresaId: t.empresaId, privadaId: t.privadaId }, () => this.pdfs.pdf(t.id, formato, 'residente'));
  }
}
