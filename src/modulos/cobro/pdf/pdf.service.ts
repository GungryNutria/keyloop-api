import { Injectable } from '@nestjs/common';
import { ContextoSolicitud } from '../../../db/contexto-solicitud';
import { celularVisible } from '../../../core/contacto';
import { Calle, Privada, Ticket, Titular, Unidad } from '../../../db/entidades';
import { LogoService } from '../../configuracion/logo.service';
import { TicketsService } from '../tickets.service';
import { renderizar } from './renderizadores';
import { FormatoTicket, lineasDeTicket, nombreMetodo, pesos, TicketImprimible } from './ticket-imprimible';

/** El PDF no se guarda: se genera cada vez desde los datos guardados, así que la reimpresión sale idéntica. */
@Injectable()
export class PdfService {
  constructor(
    private readonly contexto: ContextoSolicitud,
    private readonly tickets: TicketsService,
    private readonly logo: LogoService,
  ) {}

  async imprimible(id: string): Promise<TicketImprimible> {
    const m = this.contexto.manager();
    const t = await this.tickets.detalle(id);
    const ticket = await m.findOneByOrFail(Ticket, { id });
    const [privada, titular] = await Promise.all([m.findOneByOrFail(Privada, { id: ticket.privadaId }), m.findOneByOrFail(Titular, { id: ticket.titularId })]);
    const formato = privada.formatoTicket as FormatoTicket;
    const unidad = titular.unidadId ? await m.findOneBy(Unidad, { id: titular.unidadId }) : null;
    const calle = unidad ? await m.findOneBy(Calle, { id: unidad.calleId }) : null;
    const logo = await this.logo.resolver(formato === 'carta' ? 'color' : 'mono');
    const fecha = new Intl.DateTimeFormat('es-MX', { timeZone: privada.zonaHoraria, day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .format(ticket.creadoEn)
      .replace(/\./g, '');
    const bruto = (tipos: string[]) => t.renglones.filter((r) => tipos.includes(r.tipo)).reduce((s, r) => s + r.importeCentavos, 0);
    const numeros = new Set(t.renglones.filter((r) => r.tagId && ['mensual', 'anual', 'ciclo'].includes(r.tipo)).map((r) => r.tagId));
    return {
      formato,
      privada: privada.nombre,
      logo: logo?.datos ?? null,
      folio: t.folio,
      fecha,
      creadoEn: ticket.creadoEn,
      titular: { nombre: titular.nombre, domicilio: unidad && calle ? [calle.nombre, unidad.edificio, unidad.interior].filter(Boolean).join(', ') : null, telefono: celularVisible(titular.celular) },
      metodo: nombreMetodo(t.metodo),
      referencia: t.referencia,
      numeroDeTags: numeros.size,
      lineas: lineasDeTicket(t),
      subtotal: pesos(bruto(['mensual', 'anual', 'ciclo'])),
      ajuste: t.ajusteCentavos > 0 ? pesos(t.ajusteCentavos) : null,
      descuento: t.descuentoCentavos > 0 ? pesos(t.descuentoCentavos) : null,
      extras: bruto(['nuevo_tag', 'reposicion', 'porta_tag']) > 0 ? pesos(bruto(['nuevo_tag', 'reposicion', 'porta_tag'])) : null,
      subtotalSinIva: pesos(t.totalSinIvaCentavos),
      iva: t.ivaCentavos > 0 ? pesos(t.ivaCentavos) : null,
      ivaTasa: `${t.ivaBp / 100} %`,
      total: pesos(t.totalCentavos),
      observaciones: t.observaciones,
      cajero: t.cajero.nombre,
      agradecimiento: privada.textoAgradecimiento,
      publicidad: privada.textoPublicitario,
      anulado: t.estado === 'anulado',
    };
  }

  async pdf(id: string): Promise<{ datos: Buffer; folio: number | null }> {
    const imp = await this.imprimible(id);
    return { datos: await renderizar(imp), folio: imp.folio };
  }
}
