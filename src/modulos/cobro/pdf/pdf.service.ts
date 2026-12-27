import { Injectable } from '@nestjs/common';
import { In } from 'typeorm';
import { ContextoSolicitud } from '../../../db/contexto-solicitud';
import { celularVisible } from '../../../core/contacto';
import { Bitacora, Calle, CicloEscolar, Privada, Tag, Ticket, TicketRenglon, Titular, Unidad, Usuario } from '../../../db/entidades';
import { LogoService } from '../../configuracion/logo.service';
import { TicketsService } from '../tickets.service';
import { renderizar } from './renderizadores';
import { armarTicket, EntradaTicket, FormatoTicket, TicketImprimible } from './ticket-imprimible';

/** Formato de fecha y hora del ticket: `6 dic 2026 11:05` (sin coma), en la zona de la privada. */
function fechaHora(d: Date, zona: string): string {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('es-MX', { timeZone: zona, day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(d)
      .map((x) => [x.type, x.value.replace(/\./g, '')]),
  );
  return `${p.day} ${p.month} ${p.year} ${p.hour}:${p.minute}`;
}

function fecha(d: Date, zona: string): string {
  return fechaHora(d, zona).split(' ').slice(0, 3).join(' ');
}

/** Los textos del cuerpo que la vista previa de Configuración prueba sin guardar (el teléfono de emergencia ya no: va fijo en el ticket). */
export interface CuerpoVistaPrevia {
  textoPublicitario?: string | null;
}

/**
 * Variante del PDF. `residente` (spec 020, decisión del Chief): sin el nombre del cajero ni el motivo interno de la anulación; un anulado
 * sigue marcado ANULADO. La caja usa `caja` (por omisión), sin cambios.
 */
export type VariantePdf = 'caja' | 'residente';

/** El PDF no se guarda: se genera cada vez desde los datos guardados, así que la reimpresión sale idéntica (REQ-35). */
@Injectable()
export class PdfService {
  constructor(
    private readonly contexto: ContextoSolicitud,
    private readonly tickets: TicketsService,
    private readonly logo: LogoService,
  ) {}

  async imprimible(id: string, formato: FormatoTicket, variante: VariantePdf = 'caja'): Promise<TicketImprimible> {
    const caja = variante === 'caja';
    const m = this.contexto.manager();
    const t = await this.tickets.detalle(id);
    const ticket = await m.findOneByOrFail(Ticket, { id });
    const [privada, titular, renglones, creados] = await Promise.all([
      m.findOneByOrFail(Privada, { id: ticket.privadaId }),
      m.findOneByOrFail(Titular, { id: ticket.titularId }),
      m.find(TicketRenglon, { where: { ticketId: id } }),
      m.find(Tag, { where: { creadoPorTicketId: id } }),
    ]);
    const unidad = titular.unidadId ? await m.findOneBy(Unidad, { id: titular.unidadId }) : null;
    const calle = unidad ? await m.findOneBy(Calle, { id: unidad.calleId }) : null;
    // Spec 044: los congelados en el ticket, nunca los de hoy: corregir un RFC no cambia una reimpresión (REQ-35).
    const fiscal = ticket.datosFiscales as { rfc: string; razonSocial: string } | null;
    // El ciclo del renglón: el que guardó, o el que contiene su "Vigente hasta". Spec 028: solo de los que existían y
    // no estaban retirados al emitirse el ticket; así ni guardar otras fechas ni agregar un ciclo después cambia una reimpresión.
    const renglonCiclo = renglones.find((r) => r.tipo === 'ciclo');
    const ciclos = renglonCiclo ? await m.find(CicloEscolar, { where: { privadaId: ticket.privadaId }, order: { creadoEn: 'ASC', id: 'ASC' } }) : [];
    const ciclo = ciclos.find((c) => c.id === renglonCiclo?.cicloId) ?? ciclos.find((c) => c.creadoEn <= ticket.creadoEn && (!c.retiradoEn || c.retiradoEn > ticket.creadoEn) && !!renglonCiclo?.vigenteHasta && c.inicio <= renglonCiclo.vigenteHasta && renglonCiclo.vigenteHasta <= c.fin) ?? null;

    // Reposición: los meses van sobre el TAG anterior, pero el ticket imprime el número nuevo (plan.md §Fase C).
    // Se arma con la bitácora `tag/crear` (que guarda `reponeA`) y no con `reponeATagId`: la anulación lo borra y la reimpresión debe ser idéntica (REQ-35).
    const altas = creados.length > 0 ? await m.find(Bitacora, { where: { entidad: 'tag', accion: 'crear', entidadId: In(creados.map((c) => c.id)) } }) : [];
    const nuevoDe = new Map(altas.flatMap((b) => ((b.despues as { reponeA?: string } | null)?.reponeA ? [[(b.despues as { reponeA: string }).reponeA, creados.find((c) => c.id === b.entidadId)?.numero as string] as const] : [])));
    const reemplazos = new Map(t.renglones.flatMap((r) => (r.tagId && r.numero && nuevoDe.has(r.numero) ? [[r.tagId, nuevoDe.get(r.numero) as string] as [string, string]] : [])));
    const logo = await this.logo.resolver(formato === 'carta' ? 'color' : 'mono');
    const entrada: EntradaTicket = {
      formato,
      privada: privada.nombre,
      logo: logo?.datos ?? null,
      folio: t.folio,
      fecha: fechaHora(ticket.creadoEn, privada.zonaHoraria),
      creadoEn: ticket.creadoEn,
      anulado: t.estado === 'anulado' ? { fecha: ticket.anuladoEn ? fecha(ticket.anuladoEn, privada.zonaHoraria) : '', motivo: caja ? t.anuladoMotivo : null } : null,
      // Spec 042: en una entrega, el tipo que tenía al recibir el TAG: convertirlo después no cambia la reimpresión.
      titular: { tipo: ticket.entregaTipo ?? titular.tipo, nombre: titular.nombre, razonSocial: titular.razonSocial, escuela: titular.escuela, alumno: titular.alumno, celular: celularVisible(titular.celular) },
      domicilio: unidad && calle ? { calle: calle.nombre, edificio: unidad.edificio, interior: unidad.interior } : null,
      fiscal: fiscal ? { rfc: fiscal.rfc, razonSocial: fiscal.razonSocial } : null,
      metodo: t.metodo,
      referencia: t.referencia,
      renglones: t.renglones,
      reemplazos,
      creados: creados.map((c) => c.numero),
      ciclo: ciclo?.nombre ?? null,
      ajusteCentavos: t.ajusteCentavos,
      descuentoCentavos: t.descuentoCentavos,
      baseIvaCentavos: t.totalSinIvaCentavos,
      ivaBp: t.ivaBp,
      ivaCentavos: t.ivaCentavos,
      totalCentavos: t.totalCentavos,
      cargoServicioCentavos: ticket.cargoServicioCentavos,
      observaciones: t.observaciones,
      sustituyeFolio: t.sustituyeA?.folio ?? null,
      leyenda: t.entrega?.leyenda ?? null,
      pideFactura: ticket.requiereFactura,
      saldo: t.sustituyeA ? { centavos: t.saldoAFavorCentavos ?? 0, cobradoCentavos: t.porCobrarCentavos ?? 0, sobrante: t.devolucionSobrante } : null,
      sustituidoPorFolio: t.sustituidoPor?.folio ?? null,
      devuelto: t.devolucion,
      pasoAlNuevoCentavos: t.saldoSinDevolver?.centavos ?? 0,
      adeudosPrevios: [
        ...t.tags.flatMap((x) => (x.reanuda?.adeudoPrevio ? [{ etiqueta: x.numero ?? '', ...x.reanuda.adeudoPrevio }] : [])),
        ...(t.casa?.reanuda?.adeudoPrevio ? [{ etiqueta: t.casa.clave, ...t.casa.reanuda.adeudoPrevio }] : []),
      ],
      cajero: caja ? (t.cajero?.nombre ?? null) : null,
      agradecimiento: privada.textoAgradecimiento,
      publicidad: privada.textoPublicitario,
      // El del ticket, no el actual de la privada: cambiar el día después no cambia la reimpresión (REQ-35).
      diaInicio: ticket.diaInicioPeriodo,
    };
    return armarTicket(entrada);
  }

  async pdf(id: string, formato: FormatoTicket = '80mm', variante: VariantePdf = 'caja'): Promise<{ datos: Buffer; folio: number | null }> {
    const imp = await this.imprimible(id, formato, variante);
    return { datos: await renderizar(imp), folio: imp.folio };
  }

  /**
   * PDF de 80 mm con un ticket de muestra (datos fijos, F1-I) y el texto del cuerpo; no guarda nada. Lo que el cuerpo no
   * trae sale como está guardado; `null` o `''` lo quita, igual que en el ticket real. El teléfono de emergencia es siempre el fijo.
   */
  async vistaPrevia(cuerpo: CuerpoVistaPrevia): Promise<Buffer> {
    const m = this.contexto.manager();
    const s = this.contexto.sesion();
    const [privada, usuario] = await Promise.all([m.findOneByOrFail(Privada, { id: s.privadaActivaId as string }), m.findOneByOrFail(Usuario, { id: s.usuarioId })]);
    const logo = await this.logo.resolver('mono');
    const ticket = armarTicket({
      formato: '80mm',
      privada: privada.nombre,
      logo: logo?.datos ?? null,
      folio: 40251,
      fecha: '6 dic 2026 11:05',
      creadoEn: new Date('2026-12-06T17:05:00Z'),
      anulado: null,
      titular: { tipo: 'residente', nombre: 'María Ejemplo', razonSocial: null, escuela: null, alumno: null, celular: '5555500101' },
      domicilio: { calle: 'Roble 12', edificio: 'A', interior: '101' },
      fiscal: null,
      metodo: 'efectivo',
      referencia: null,
      renglones: [
        { tipo: 'mensual', tagId: 'a', numero: '10000001', sinNumero: false, desdeMes: '2026-12', hastaMes: '2027-02', mesesCubiertos: 3, mesesCobrados: 3, mesesRegalo: 0, cantidadRegalo: 0, vigenteHasta: null, cantidad: 1, precioUnitarioCentavos: 9000, importeCentavos: 27000 },
        { tipo: 'mensual', tagId: 'b', numero: '10000002', sinNumero: false, desdeMes: '2026-12', hastaMes: '2027-02', mesesCubiertos: 3, mesesCobrados: 3, mesesRegalo: 0, cantidadRegalo: 0, vigenteHasta: null, cantidad: 1, precioUnitarioCentavos: 9000, importeCentavos: 27000 },
      ],
      reemplazos: new Map(),
      creados: [],
      ciclo: null,
      ajusteCentavos: 0,
      descuentoCentavos: 0,
      baseIvaCentavos: 54000,
      ivaBp: 1600,
      ivaCentavos: 0,
      totalCentavos: 54000,
      cargoServicioCentavos: 0,
      observaciones: null,
      cajero: usuario.nombre,
      agradecimiento: privada.textoAgradecimiento,
      publicidad: cuerpo.textoPublicitario === undefined ? privada.textoPublicitario : cuerpo.textoPublicitario,
      diaInicio: privada.diaInicioPeriodo,
    });
    return renderizar(ticket);
  }
}
