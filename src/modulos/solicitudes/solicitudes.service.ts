import { Injectable } from '@nestjs/common';
import { In } from 'typeorm';
import { ErrorApi } from '../../comun/error-api';
import { normalizarMes } from '../../core/meses';
import { puede } from '../../core/matriz';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { Solicitud, Tag, Ticket, TicketRenglon, Usuario } from '../../db/entidades';
import { BitacoraService } from '../bitacora/bitacora.service';
import type {
  AprobarDto, ConsultaSolicitudesDto, ListaSolicitudesDto, RechazarDto, RegresoDto, SolicitudCreadaDto, SolicitudDto,
} from './solicitudes.dto';

const NO_ENCONTRADO = () => new ErrorApi(404, 'NO_ENCONTRADO', 'No se encontró lo que buscas.');
const MOTIVO_REQUERIDO = (mensaje: string) => new ErrorApi(422, 'MOTIVO_REQUERIDO', mensaje);
const lleno = (x: string | undefined): x is string => typeof x === 'string' && x.trim() !== '';
const LINEAS_DE_TAG = ['mensual', 'anual', 'ciclo'];
const primerDia = (m: string | null): string | null => (m ? `${m}-01` : null);

/** Solicitudes de anulación y activación de reposición, con la regla de dos personas (REQ-51, REQ-72, REQ-86, D-1, D-4). */
@Injectable()
export class SolicitudesService {
  constructor(
    private readonly contexto: ContextoSolicitud,
    private readonly bitacora: BitacoraService,
  ) {}

  private get m() {
    return this.contexto.manager();
  }
  private get privadaId(): string {
    return this.contexto.sesion().privadaActivaId as string;
  }

  // --- solicitar la anulación (cajero, supervisor o administrador solicitan) ---

  async solicitarAnulacion(ticketId: string, motivo: string | undefined): Promise<SolicitudCreadaDto> {
    const s = this.contexto.sesion();
    // Cualquier usuario de caja solicita la anulación de un ticket de su privada (matriz); autorizar es de otra persona.
    const ticket = await this.m.findOneBy(Ticket, { id: ticketId, privadaId: this.privadaId });
    if (!ticket) throw NO_ENCONTRADO();
    if (!lleno(motivo)) throw MOTIVO_REQUERIDO('La anulación necesita un motivo.');
    if (ticket.estado !== 'vigente') throw new ErrorApi(422, 'TICKET_NO_ANULABLE', 'Solo se anulan tickets vigentes.', { detalles: { estado: ticket.estado } });
    if (await this.m.existsBy(Solicitud, { ticketId, tipo: 'anulacion', estado: 'pendiente' })) {
      throw new ErrorApi(409, 'SOLICITUD_PENDIENTE', 'Ese ticket ya tiene una solicitud de anulación pendiente.');
    }
    const regresos = await this.calcularRegresos(ticket);
    const id = (await this.m.insert(Solicitud, {
      empresaId: s.empresaId as string, privadaId: this.privadaId, tipo: 'anulacion', estado: 'pendiente', ticketId, motivo: motivo.trim(),
      solicitadaPor: s.usuarioId, registroDineroPor: ticket.cajeroId, creadoPor: s.usuarioId,
    })).identifiers[0].id as string;
    await this.bitacora.registrar({ entidad: 'solicitud', entidadId: id, privadaId: this.privadaId, accion: 'solicitar_anulacion', despues: { ticketId, folio: ticket.folio }, motivo: motivo.trim() });
    return { solicitudId: id, regresos };
  }

  /** A qué pagado hasta vuelve cada TAG; 409 si otro ticket vigente paga meses posteriores (REQ-72). */
  private async calcularRegresos(ticket: Ticket): Promise<RegresoDto[]> {
    const lineas = (await this.m.find(TicketRenglon, { where: { ticketId: ticket.id, tipo: In(LINEAS_DE_TAG) } })).filter((r) => r.tagId);
    if (lineas.length === 0) return [];
    const [posterior]: { folio: string; tag_id: string }[] = await this.m.query(
      `SELECT t2.folio, r2.tag_id FROM ticket_renglones r2
       JOIN tickets t2 ON t2.id = r2.ticket_id
       JOIN ticket_renglones r1 ON r1.tag_id = r2.tag_id AND r1.ticket_id = $1 AND r1.tipo = ANY ($2)
       WHERE t2.estado = 'vigente' AND t2.id <> $1 AND r2.tipo = ANY ($2) AND r2.hasta_mes >= r1.desde_mes
       ORDER BY t2.folio LIMIT 1`,
      [ticket.id, LINEAS_DE_TAG],
    );
    if (posterior) {
      throw new ErrorApi(409, 'ANULAR_POSTERIOR_PRIMERO', `Primero hay que anular el ticket ${posterior.folio}, que paga meses posteriores del mismo TAG.`, {
        detalles: { folioPosterior: Number(posterior.folio), tagId: posterior.tag_id },
      });
    }
    const porTag = new Map<string, TicketRenglon>();
    for (const l of lineas) {
      const previo = porTag.get(l.tagId as string);
      if (!previo || (l.desdeMes as string) < (previo.desdeMes as string)) porTag.set(l.tagId as string, l);
    }
    const tags = await this.m.find(Tag, { where: { id: In([...porTag.keys()]) } });
    // Por número de TAG: el orden de los renglones en la base no está garantizado.
    return [...porTag.entries()]
      .map(([tagId, l]) => ({
        tagId,
        numero: tags.find((t) => t.id === tagId)?.numero as string,
        pagadoHasta: l.pagadoHastaAnterior ? normalizarMes(l.pagadoHastaAnterior) : null,
      }))
      .sort((x, y) => x.numero.localeCompare(y.numero));
  }

  // --- bandeja ---

  async listar(q: ConsultaSolicitudesDto): Promise<ListaSolicitudesDto> {
    const s = this.contexto.sesion();
    const propias = s.rol === 'cajero' || q.mias === 'true';
    const base = () => {
      const qb = this.m.createQueryBuilder(Solicitud, 'x').where('x.privadaId = :p', { p: this.privadaId });
      if (propias) qb.andWhere('x.solicitadaPor = :yo', { yo: s.usuarioId });
      return qb;
    };
    const lista = base();
    if (q.estado) lista.andWhere('x.estado = :estado', { estado: q.estado });
    const pagina = q.pagina ?? 1;
    const tamano = q.tamano ?? 50;
    const filas = await lista.orderBy('x.creadoEn', 'DESC').addOrderBy('x.id', 'DESC').skip((pagina - 1) * tamano).take(tamano).getMany();
    const pendientes = await base().andWhere("x.estado = 'pendiente'").getCount();

    const usuarios = await this.m.find(Usuario, { where: { id: In([...new Set(filas.flatMap((f) => [f.solicitadaPor, f.resueltaPor, f.registroDineroPor]).filter((x): x is string => !!x))]) } });
    const tickets = await this.m.find(Ticket, { where: { id: In(filas.map((f) => f.ticketId).filter((x): x is string => !!x)) } });
    const tags = await this.m.find(Tag, { where: { id: In(filas.map((f) => f.tagId).filter((x): x is string => !!x)) } });
    const persona = (id: string | null) => (id ? { id, nombre: usuarios.find((u) => u.id === id)?.nombre ?? '' } : null);
    return {
      pendientes,
      items: filas.map((f): SolicitudDto => ({
        id: f.id, tipo: f.tipo as SolicitudDto['tipo'], estado: f.estado as SolicitudDto['estado'], ticketId: f.ticketId,
        ticketFolio: tickets.find((t) => t.id === f.ticketId)?.folio ?? null, tagId: f.tagId, tagNumero: tags.find((t) => t.id === f.tagId)?.numero ?? null,
        motivo: f.motivo, solicitadaPor: persona(f.solicitadaPor) as { id: string; nombre: string }, resueltaPor: persona(f.resueltaPor),
        resueltaEn: f.resueltaEn?.toISOString() ?? null, motivoRechazo: f.motivoRechazo, creadaEn: f.creadoEn.toISOString(),
        autorizable: f.estado === 'pendiente' && this.razonNoAutorizable(f, usuarios.find((u) => u.id === f.registroDineroPor)?.rol) === null,
      })),
    };
  }

  // --- resolver ---

  /** La solicitud, bloqueada, y la comprobación del principio 2 y del rol del autorizador (AC-71, AC-72). */
  private async paraResolver(id: string, credenciales: object | undefined): Promise<Solicitud> {
    const s = this.contexto.sesion();
    if (!puede('solicitud.autorizar', s.rol)) throw new ErrorApi(403, 'SIN_PERMISO', 'No tienes permiso para esta acción.', { detalles: { rolRequerido: ['supervisor', 'administrador'] } });
    if (credenciales) throw new ErrorApi(422, 'CREDENCIALES_NO_DISPONIBLES', 'La autorización con credenciales en el momento llega en una fase posterior.');
    const sol = await this.m.createQueryBuilder(Solicitud, 'x').setLock('pessimistic_write').where('x.id = :id AND x.privadaId = :p', { id, p: this.privadaId }).getOne();
    if (!sol) throw NO_ENCONTRADO();
    if (sol.estado !== 'pendiente') throw new ErrorApi(409, 'SOLICITUD_RESUELTA', 'La solicitud ya se resolvió.', { detalles: { estado: sol.estado } });
    const cobrador = sol.registroDineroPor ? await this.m.findOneBy(Usuario, { id: sol.registroDineroPor }) : null;
    const razon = this.razonNoAutorizable(sol, cobrador?.rol);
    if (razon) throw new ErrorApi(422, 'AUTORIZADOR_INVALIDO', razon);
    return sol;
  }

  /** Por qué el usuario de la sesión no puede autorizar la solicitud (principio 2, AC-71, AC-72); nulo si puede. */
  private razonNoAutorizable(sol: Solicitud, rolCobrador: string | undefined): string | null {
    const s = this.contexto.sesion();
    if (!puede('solicitud.autorizar', s.rol)) return 'No tienes permiso para autorizar.';
    if (s.usuarioId === sol.solicitadaPor) return 'Nadie autoriza lo que solicitó.';
    if (s.usuarioId === sol.registroDineroPor) return 'Nadie autoriza lo que cobró.';
    if (rolCobrador === 'supervisor' && s.rol !== 'administrador') return 'Lo cobrado por un supervisor lo autoriza un administrador.';
    return null;
  }

  async aprobar(id: string, dto: AprobarDto): Promise<SolicitudDto> {
    const sol = await this.paraResolver(id, dto.credenciales);
    if (sol.tipo === 'anulacion') await this.anular(sol);
    else if (sol.tipo === 'activacion_reposicion') await this.activar(sol);
    else throw new ErrorApi(422, 'FUNCION_NO_DISPONIBLE', 'El descuento libre llega en una fase posterior.');
    await this.cerrar(sol, 'aprobada', null);
    return this.una(id);
  }

  async rechazar(id: string, dto: RechazarDto): Promise<SolicitudDto> {
    if (!lleno(dto.motivo)) throw MOTIVO_REQUERIDO('Rechazar una solicitud necesita un motivo.');
    const sol = await this.paraResolver(id, dto.credenciales);
    await this.cerrar(sol, 'rechazada', dto.motivo.trim());
    await this.bitacora.registrar({ entidad: 'solicitud', entidadId: id, privadaId: this.privadaId, accion: 'rechazar', antes: { estado: 'pendiente' }, despues: { estado: 'rechazada' }, motivo: dto.motivo.trim(), usuarioId: sol.solicitadaPor, autorizoId: this.contexto.sesion().usuarioId });
    return this.una(id);
  }

  private async cerrar(sol: Solicitud, estado: 'aprobada' | 'rechazada', motivoRechazo: string | null): Promise<void> {
    const s = this.contexto.sesion();
    await this.m.update(Solicitud, { id: sol.id }, { estado, resueltaPor: s.usuarioId, resueltaEn: new Date(), motivoRechazo, actualizadoEn: new Date(), actualizadoPor: s.usuarioId });
  }

  private async una(id: string): Promise<SolicitudDto> {
    const r = await this.listar({ pagina: 1, tamano: 200 });
    return r.items.find((x) => x.id === id) as SolicitudDto;
  }

  // --- anulación aprobada ---

  private async anular(sol: Solicitud): Promise<void> {
    const s = this.contexto.sesion();
    const ticket = await this.m.createQueryBuilder(Ticket, 't').setLock('pessimistic_write').where('t.id = :id', { id: sol.ticketId }).getOneOrFail();
    if (ticket.estado !== 'vigente') throw new ErrorApi(409, 'TICKET_NO_VIGENTE', 'El ticket ya no está vigente.', { detalles: { estado: ticket.estado } });
    const renglones = await this.m.find(TicketRenglon, { where: { ticketId: ticket.id } });
    const idsTags = [...new Set(renglones.map((r) => r.tagId).filter((x): x is string => !!x))];
    if (idsTags.length) await this.m.createQueryBuilder(Tag, 't').setLock('pessimistic_write').where('t.id IN (:...ids)', { ids: idsTags }).getMany();

    const regresos = await this.calcularRegresos(ticket);
    for (const r of regresos) {
      const antes = await this.m.findOneByOrFail(Tag, { id: r.tagId });
      await this.m.update(Tag, { id: r.tagId }, { pagadoHasta: primerDia(r.pagadoHasta), actualizadoEn: new Date(), actualizadoPor: s.usuarioId });
      await this.bitacora.registrar({
        entidad: 'tag', entidadId: r.tagId, privadaId: this.privadaId, accion: 'regresar_pagado_hasta',
        antes: { pagadoHasta: antes.pagadoHasta ? normalizarMes(antes.pagadoHasta) : null }, despues: { pagadoHasta: r.pagadoHasta },
        motivo: sol.motivo, usuarioId: sol.solicitadaPor, autorizoId: s.usuarioId,
      });
    }
    // Una reposición sin activar se cancela con el ticket (REQ-29); una ya activada no se puede deshacer aquí.
    for (const l of renglones.filter((x) => x.tipo === 'reposicion' && x.tagId)) {
      const nuevo = await this.m.findOneByOrFail(Tag, { id: l.tagId as string });
      if (nuevo.estadoAdmin !== 'pendiente_activar') {
        throw new ErrorApi(422, 'REPOSICION_ACTIVADA', 'La reposición de este ticket ya se activó; no se puede anular el ticket.', { detalles: { tagId: nuevo.id, numero: nuevo.numero } });
      }
      await this.m.update(Tag, { id: nuevo.id }, { estadoAdmin: 'cancelado', motivoEstado: 'Se anuló el ticket de la reposición', actualizadoEn: new Date(), actualizadoPor: s.usuarioId });
      await this.m.update(Solicitud, { tagId: nuevo.id, tipo: 'activacion_reposicion', estado: 'pendiente' }, { estado: 'rechazada', resueltaPor: s.usuarioId, resueltaEn: new Date(), motivoRechazo: 'Se anuló el ticket de la reposición' });
      await this.bitacora.registrar({ entidad: 'tag', entidadId: nuevo.id, privadaId: this.privadaId, accion: 'cancelar', antes: { estadoAdmin: 'pendiente_activar' }, despues: { estadoAdmin: 'cancelado' }, motivo: 'Se anuló el ticket de la reposición', usuarioId: sol.solicitadaPor, autorizoId: s.usuarioId });
    }
    await this.m.update(Ticket, { id: ticket.id }, { estado: 'anulado', anuladoEn: new Date(), anuladoPor: sol.solicitadaPor, anuladoMotivo: sol.motivo, anuladoAutorizoPor: s.usuarioId, actualizadoEn: new Date(), actualizadoPor: s.usuarioId });
    await this.bitacora.registrar({
      entidad: 'ticket', entidadId: ticket.id, privadaId: this.privadaId, accion: 'anular', antes: { estado: 'vigente', folio: ticket.folio }, despues: { estado: 'anulado', folio: ticket.folio },
      motivo: sol.motivo, usuarioId: sol.solicitadaPor, autorizoId: s.usuarioId,
    });
  }

  // --- activación de la reposición ---

  private async activar(sol: Solicitud): Promise<void> {
    const s = this.contexto.sesion();
    const nuevo = await this.m.createQueryBuilder(Tag, 't').setLock('pessimistic_write').where('t.id = :id', { id: sol.tagId }).getOneOrFail();
    if (nuevo.estadoAdmin !== 'pendiente_activar') throw new ErrorApi(409, 'TAG_NO_PENDIENTE', 'El TAG nuevo ya no está pendiente de activar.', { detalles: { estadoAdmin: nuevo.estadoAdmin } });
    // Los meses cobrados junto con la reposición se aplicaron al TAG anterior (el nuevo no es cobrable mientras está pendiente): al activar pasan al nuevo.
    const anterior = nuevo.reponeATagId ? await this.m.findOneBy(Tag, { id: nuevo.reponeATagId }) : null;
    const pagadoHasta = anterior?.pagadoHasta ?? nuevo.pagadoHasta;
    await this.m.update(Tag, { id: nuevo.id }, { estadoAdmin: 'activo', motivoEstado: 'Reposición', pagadoHasta, actualizadoEn: new Date(), actualizadoPor: s.usuarioId });
    const mes = (x: string | null): string | null => (x ? normalizarMes(x) : null);
    await this.bitacora.registrar({
      entidad: 'tag', entidadId: nuevo.id, privadaId: this.privadaId, accion: 'activar',
      antes: { estadoAdmin: 'pendiente_activar', pagadoHasta: mes(nuevo.pagadoHasta) }, despues: { estadoAdmin: 'activo', pagadoHasta: mes(pagadoHasta) }, motivo: 'reposición',
    });
    if (anterior && anterior.estadoAdmin !== 'cancelado') {
      await this.m.update(Tag, { id: anterior.id }, { estadoAdmin: 'cancelado', motivoEstado: 'reposición', actualizadoEn: new Date(), actualizadoPor: s.usuarioId });
      await this.bitacora.registrar({ entidad: 'tag', entidadId: anterior.id, privadaId: this.privadaId, accion: 'cancelar', antes: { estadoAdmin: anterior.estadoAdmin }, despues: { estadoAdmin: 'cancelado' }, motivo: 'reposición' });
    }
  }
}
