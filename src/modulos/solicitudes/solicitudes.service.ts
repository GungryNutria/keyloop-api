import { Injectable } from '@nestjs/common';
import { In } from 'typeorm';
import { ErrorApi } from '../../comun/error-api';
import { normalizarMes } from '../../core/meses';
import { type Accion, puede, puedeAutorizar } from '../../core/matriz';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { CierreCaja, Gasto, Solicitud, Tag, Ticket, TicketRenglon, Titular, Unidad, Usuario } from '../../db/entidades';
import { BitacoraService } from '../bitacora/bitacora.service';
import { aplicarAjusteAprobado } from '../cierres/ajuste';
import { cancelarGastoAprobado } from '../gastos/cancelacion';
import { candadoCierreExclusivo } from '../gastos/cierre-del-dia';
import { cubiertoPorCasa } from '../../core/casa';
import type { EstadoAdmin, TipoTitular } from '../../core/tipos';
import { bloquearCasa, espejarCasa, modalidadBloqueada, modalidadCobro, tagsCubiertos } from '../unidades/casa';
import type {
  AprobarDto, ConsultaSolicitudesDto, ListaSolicitudesDto, RechazarDto, RegresoDto, SolicitudCreadaDto, SolicitudDto,
} from './solicitudes.dto';

const ACTIVACION_RETIRADA = () =>
  new ErrorApi(422, 'ACTIVACION_RETIRADA', 'La activación de reposiciones se retiró. Cambie el estado del TAG desde su ficha.');
const NO_ENCONTRADO = () => new ErrorApi(404, 'NO_ENCONTRADO', 'No se encontró lo que buscas.');
const MOTIVO_REQUERIDO = (mensaje: string) => new ErrorApi(422, 'MOTIVO_REQUERIDO', mensaje);
const lleno = (x: string | undefined): x is string => typeof x === 'string' && x.trim() !== '';
const LINEAS_DE_TAG = ['mensual', 'anual', 'ciclo'];
const primerDia = (m: string | null): string | null => (m ? `${m}-01` : null);
/** Tipos cuya autorización exige además su propia acción de la matriz; `cierre_ajuste` → `cierre.modificar`: solo el administrador (spec 011, D-T5). */
const ACCION_DEL_TIPO: Partial<Record<string, Accion>> = { gasto_cancelacion: 'gasto.cancelar', cierre_ajuste: 'cierre.modificar' };

/** Solicitudes de anulación (y las de activación de reposición que quedaron de antes de la 003), con la regla de dos personas (REQ-51, REQ-72, REQ-86, D-4). */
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

  /**
   * Qué le pasa a cada TAG al anular el ticket (REQ-29, REQ-72): el pagado hasta que regresa, los TAGs que el ticket dio de alta se
   * cancelan y el TAG repuesto vuelve a su estado. 409 si otro ticket vigente paga meses posteriores de esos TAGs o repone un
   * TAG que este ticket creó. Ordenado por número de TAG.
   */
  private async calcularRegresos(ticket: Ticket): Promise<RegresoDto[]> {
    const renglones = await this.m.find(TicketRenglon, { where: { ticketId: ticket.id } });
    const lineas = renglones.filter((r) => LINEAS_DE_TAG.includes(r.tipo) && r.tagId);
    const creados = await this.m.find(Tag, { where: { creadoPorTicketId: ticket.id } });
    const cuota = renglones.find((r) => r.tipo === 'cuota_unidad' && r.unidadId);
    if (lineas.length === 0 && creados.length === 0 && !cuota) return [];
    const modalidad = await modalidadCobro(this.m, this.privadaId);
    // Spec 008 (F-1): la cuota de una casa solo se anula mientras la privada cobra por casa; de regreso en por TAG la casa ya no es la
    // fuente de verdad y regresarla pisaría lo que se cobró después por TAG. No se escribe nada.
    if (cuota && modalidad !== 'por_unidad') {
      throw new ErrorApi(409, 'ANULAR_CUOTA_FUERA_DE_MODALIDAD', 'Este ticket cobra la cuota de una casa y la privada ya no cobra por casa; no se puede anular.', {
        detalles: { unidadId: cuota.unidadId, modalidadCobro: modalidad },
      });
    }
    if (modalidad === 'por_unidad' && lineas.length > 0) await this.lineasDeLaCasa(lineas);
    if (cuota) {
      // Spec 008 (R-6): otro ticket vigente que paga meses posteriores de la misma casa se anula primero.
      const [posterior]: { folio: string; unidad_id: string }[] = await this.m.query(
        `SELECT t2.folio, r2.unidad_id FROM ticket_renglones r2 JOIN tickets t2 ON t2.id = r2.ticket_id
         WHERE r2.privada_id = $1 AND r2.unidad_id = $2 AND r2.tipo = 'cuota_unidad' AND t2.estado = 'vigente' AND t2.id <> $3 AND r2.hasta_mes >= $4
         ORDER BY t2.folio LIMIT 1`,
        [this.privadaId, cuota.unidadId, ticket.id, cuota.desdeMes],
      );
      if (posterior) {
        throw new ErrorApi(409, 'ANULAR_POSTERIOR_PRIMERO', `Primero hay que anular el ticket ${posterior.folio}, que paga meses posteriores de la misma casa.`, {
          detalles: { folioPosterior: Number(posterior.folio), unidadId: posterior.unidad_id },
        });
      }
    }
    if (lineas.length > 0) {
      const [posterior]: { folio: string; tag_id: string }[] = await this.m.query(
        `SELECT t2.folio, r2.tag_id FROM ticket_renglones r2
         JOIN tickets t2 ON t2.id = r2.ticket_id
         JOIN ticket_renglones r1 ON r1.tag_id = r2.tag_id AND r1.ticket_id = $1 AND r1.tipo = ANY ($2)
         WHERE t2.estado = 'vigente' AND t2.id <> $1 AND r2.tipo = ANY ($2) AND r2.hasta_mes >= r1.desde_mes
         ORDER BY t2.folio LIMIT 1`,
        [ticket.id, LINEAS_DE_TAG],
      );
      if (posterior) this.bloquear(posterior);
    }
    if (creados.length > 0) {
      // Los meses que otro ticket cobra de un TAG que este creó (p. ej. el nuevo de una reposición) o su propia reposición se perderían.
      const [posterior]: { folio: string; tag_id: string }[] = await this.m.query(
        `SELECT t2.folio, r2.tag_id FROM ticket_renglones r2
         JOIN tickets t2 ON t2.id = r2.ticket_id
         JOIN tags g ON g.id = r2.tag_id
         WHERE t2.estado = 'vigente' AND t2.id <> $1
           AND ((r2.tipo = ANY ($2) AND g.creado_por_ticket_id = $1) OR (r2.tipo = 'reposicion' AND g.repone_a_tag_id = ANY ($3::uuid[])))
         ORDER BY t2.folio LIMIT 1`,
        [ticket.id, LINEAS_DE_TAG, creados.map((t) => t.id)],
      );
      if (posterior) this.bloquear(posterior);
    }

    const regresos = new Map<string, RegresoDto>();
    // Spec 008 (R-6): la casa regresa a lo que tenía antes de la cuota, y con ella (espejo) los TAGs que cubre hoy.
    if (cuota) {
      const anterior = cuota.pagadoHastaAnterior ? normalizarMes(cuota.pagadoHastaAnterior) : null;
      for (const t of await tagsCubiertos(this.m, this.privadaId, [cuota.unidadId as string])) {
        regresos.set(t.id, { tagId: t.id, numero: t.numero, pagadoHasta: anterior, efecto: 'regresa_pagado', estadoAdminNuevo: null });
      }
    }
    const porTag = new Map<string, TicketRenglon>();
    for (const l of lineas) {
      const previo = porTag.get(l.tagId as string);
      if (!previo || (l.desdeMes as string) < (previo.desdeMes as string)) porTag.set(l.tagId as string, l);
    }
    const idsAnteriores = creados.flatMap((t) => (t.reponeATagId ? [t.reponeATagId] : []));
    const idsTags = [...porTag.keys(), ...idsAnteriores];
    const tags = idsTags.length ? await this.m.find(Tag, { where: { id: In(idsTags) } }) : [];
    const numero = (id: string) => tags.find((t) => t.id === id)?.numero as string;
    for (const [tagId, l] of porTag) {
      regresos.set(tagId, { tagId, numero: numero(tagId), pagadoHasta: l.pagadoHastaAnterior ? normalizarMes(l.pagadoHastaAnterior) : null, efecto: 'regresa_pagado', estadoAdminNuevo: null });
    }
    // El TAG repuesto vuelve al estado que tenía; sus meses (si el ticket también los cobró) regresan con él.
    for (const nuevo of creados.filter((t) => t.reponeATagId)) {
      const anterior = tags.find((t) => t.id === nuevo.reponeATagId) as Tag;
      // Spec 017 (D-6): SACADO ya no existe; el que estaba sacado al reponerse vuelve a cancelado (con motivo `sacado`, al anular).
      const anteriorEstado = renglones.find((r) => r.tipo === 'reposicion' && r.tagId === nuevo.id)?.estadoAdminAnterior ?? 'activo';
      const estado = anteriorEstado === 'sacado' ? 'cancelado' : anteriorEstado;
      regresos.set(anterior.id, {
        tagId: anterior.id, numero: anterior.numero, efecto: 'vuelve_a_estado', estadoAdminNuevo: estado,
        pagadoHasta: regresos.get(anterior.id)?.pagadoHasta ?? (anterior.pagadoHasta ? normalizarMes(anterior.pagadoHasta) : null),
      });
    }
    // Los TAGs que el ticket dio de alta se cancelan (si alguien ya los canceló a mano, no queda nada que hacer).
    for (const t of creados.filter((x) => x.estadoAdmin !== 'cancelado')) {
      regresos.set(t.id, { tagId: t.id, numero: t.numero, pagadoHasta: null, efecto: 'se_cancela', estadoAdminNuevo: 'cancelado' });
    }
    return [...regresos.values()].sort((x, y) => x.numero.localeCompare(y.numero));
  }

  /**
   * Spec 008 (P-19): un ticket por TAG emitido antes de cobrar por casa no se anula si alguno de sus TAGs
   * hoy lo cubre una casa: su pagado hasta ya es el de la casa y regresarlo la dejaría dispareja. 409; no se escribe nada.
   */
  private async lineasDeLaCasa(lineas: TicketRenglon[]): Promise<void> {
    const tags = await this.m.find(Tag, { where: { id: In([...new Set(lineas.map((l) => l.tagId as string))]) } });
    const titulares = await this.m.find(Titular, { where: { id: In([...new Set(tags.map((t) => t.titularId))]) } });
    const cubierto = tags
      .filter((t) => {
        const d = titulares.find((x) => x.id === t.titularId);
        return !!d && cubiertoPorCasa('por_unidad', { tipoTitular: d.tipo as TipoTitular, titularActivo: d.estado === 'activo', unidadId: d.unidadId, sinCobro: t.sinCobro, estadoAdmin: t.estadoAdmin as EstadoAdmin });
      })
      .sort((a, b) => a.numero.localeCompare(b.numero))[0];
    if (cubierto) {
      throw new ErrorApi(409, 'ANULAR_DESDE_LA_CASA', `El TAG ${cubierto.numero} ahora lo cubre la cuota de su casa: su pagado hasta es el de la casa y este ticket ya no se puede anular.`, {
        detalles: { tagId: cubierto.id, unidadId: titulares.find((x) => x.id === cubierto.titularId)?.unidadId ?? null },
      });
    }
  }

  /** La casa del titular si la privada cobra por casa y la casa lo cubre (residente activo con casa); si no, nula. */
  private async casaDelTitular(titularId: string): Promise<string | null> {
    if ((await modalidadCobro(this.m, this.privadaId)) !== 'por_unidad') return null;
    const t = await this.m.findOneBy(Titular, { id: titularId });
    return t && t.tipo === 'residente' && t.estado === 'activo' ? t.unidadId : null;
  }

  private bloquear(posterior: { folio: string; tag_id: string }): never {
    throw new ErrorApi(409, 'ANULAR_POSTERIOR_PRIMERO', `Primero hay que anular el ticket ${posterior.folio}, que paga meses posteriores del mismo TAG.`, {
      detalles: { folioPosterior: Number(posterior.folio), tagId: posterior.tag_id },
    });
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
    return { pendientes, items: await this.armar(filas) };
  }

  /** Las filas como `SolicitudDto`, con sus personas, ticket, TAG, efecto de la anulación y detalle del descuento. */
  private async armar(filas: Solicitud[]): Promise<SolicitudDto[]> {
    const usuarios = await this.m.find(Usuario, { where: { id: In([...new Set(filas.flatMap((f) => [f.solicitadaPor, f.resueltaPor, f.registroDineroPor]).filter((x): x is string => !!x))]) } });
    const tickets = await this.m.find(Ticket, { where: { id: In(filas.map((f) => f.ticketId).filter((x): x is string => !!x)) } });
    const tags = await this.m.find(Tag, { where: { id: In(filas.map((f) => f.tagId).filter((x): x is string => !!x)) } });
    const gastos = await this.m.find(Gasto, { where: { id: In(filas.map((f) => f.gastoId).filter((x): x is string => !!x)) } });
    const cierres = await this.m.find(CierreCaja, { where: { id: In(filas.map((f) => f.cierreId).filter((x): x is string => !!x)) } });
    const persona = (id: string | null) => (id ? { id, nombre: usuarios.find((u) => u.id === id)?.nombre ?? '' } : null);
    // El efecto por TAG de las anulaciones pendientes, calculado igual que al solicitarlas; si otro ticket posterior la bloquea, queda vacío.
    const regresos = new Map<string, RegresoDto[]>();
    for (const f of filas.filter((x) => x.tipo === 'anulacion' && x.estado === 'pendiente')) {
      const ticket = tickets.find((t) => t.id === f.ticketId);
      if (!ticket) continue;
      try {
        regresos.set(f.id, await this.calcularRegresos(ticket));
      } catch (e) {
        if (!(e instanceof ErrorApi) || e.getStatus() !== 409) throw e;
      }
    }
    // Spec 006 (R-6): alcance y TAGs del descuento libre, con su número.
    const descuentoDe = (f: Solicitud) => (f.tipo === 'descuento_libre' ? tickets.find((t) => t.id === f.ticketId)?.descuentoDetalle ?? null : null);
    const idsDescuento = filas.flatMap((f) => {
      const d = descuentoDe(f);
      return d?.alcance === 'tags' ? d.tags.map((x) => x.tagId) : [];
    });
    const tagsDescuento = idsDescuento.length ? await this.m.find(Tag, { where: { id: In([...new Set(idsDescuento)]) } }) : [];
    const descuento = (f: Solicitud): SolicitudDto['descuento'] => {
      const d = descuentoDe(f);
      if (!d) return null;
      const porTag = d.alcance === 'tags' ? d.tags : [];
      return { alcance: d.alcance, tags: porTag.map((x) => ({ tagId: x.tagId, numero: tagsDescuento.find((t) => t.id === x.tagId)?.numero ?? '', montoCentavos: x.centavos })) };
    };
    // Spec 010: el gasto de una `gasto_cancelacion`.
    const gasto = (f: Solicitud): SolicitudDto['gasto'] => {
      const g = gastos.find((x) => x.id === f.gastoId);
      return g ? { id: g.id, folio: g.folio, montoCentavos: g.montoCentavos, concepto: g.concepto, estado: g.estado } : null;
    };
    // Spec 011 (API-4): el cierre de un `cierre_ajuste`; `ajusteCentavos` es el ajuste acumulado que quedaría, no un incremento.
    const cierreAjuste = (f: Solicitud): SolicitudDto['cierreAjuste'] => {
      const c = cierres.find((x) => x.id === f.cierreId);
      return c ? { cierreId: c.id, cierreFecha: c.fecha, saldoCalculadoCentavos: c.saldoCalculadoCentavos, ajusteCentavos: f.montoCentavos as number } : null;
    };
    return filas.map((f): SolicitudDto => ({
      id: f.id, tipo: f.tipo as SolicitudDto['tipo'], estado: f.estado as SolicitudDto['estado'], ticketId: f.ticketId,
      ticketFolio: tickets.find((t) => t.id === f.ticketId)?.folio ?? null, ticketEstado: tickets.find((t) => t.id === f.ticketId)?.estado ?? null,
      tagId: f.tagId, tagNumero: tags.find((t) => t.id === f.tagId)?.numero ?? null, montoCentavos: f.montoCentavos, descuento: descuento(f), gasto: gasto(f), cierreAjuste: cierreAjuste(f),
      motivo: f.motivo, solicitadaPor: persona(f.solicitadaPor) as { id: string; nombre: string }, resueltaPor: persona(f.resueltaPor),
      resueltaEn: f.resueltaEn?.toISOString() ?? null, motivoRechazo: f.motivoRechazo, creadaEn: f.creadoEn.toISOString(),
      regresos: regresos.get(f.id) ?? [],
      autorizable: f.estado === 'pendiente' && this.razonNoAutorizable(f, usuarios.find((u) => u.id === f.registroDineroPor)?.rol) === null,
    }));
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
    // Revisión por tipo (spec 010, H-E): la acción de la matriz del tipo también debe dejar autorizar a ese rol.
    const accion = ACCION_DEL_TIPO[sol.tipo];
    if (accion && !puedeAutorizar(accion, s.rol)) return 'No tienes permiso para autorizar.';
    if (s.usuarioId === sol.solicitadaPor) return 'Nadie autoriza lo que solicitó.';
    if (s.usuarioId === sol.registroDineroPor) return 'Nadie autoriza lo que cobró.';
    if (rolCobrador === 'supervisor' && s.rol !== 'administrador') return 'Lo cobrado por un supervisor lo autoriza un administrador.';
    return null;
  }

  async aprobar(id: string, dto: AprobarDto): Promise<SolicitudDto> {
    // Spec 011 (D-7): el candado exclusivo `cierre:` va antes de cualquier bloqueo de fila, incluida la solicitud FOR UPDATE de `paraResolver`.
    const previa = await this.m.findOneBy(Solicitud, { id, privadaId: this.privadaId });
    if (previa?.tipo === 'cierre_ajuste') await candadoCierreExclusivo(this.m, this.privadaId);
    const sol = await this.paraResolver(id, dto.credenciales);
    if (sol.tipo === 'activacion_reposicion') throw ACTIVACION_RETIRADA();
    if (sol.tipo === 'anulacion') await this.anular(sol);
    if (sol.tipo === 'gasto_cancelacion') await cancelarGastoAprobado(this.m, this.bitacora, sol, this.contexto.sesion().usuarioId);
    if (sol.tipo === 'cierre_ajuste') await aplicarAjusteAprobado(this.m, this.bitacora, sol, this.contexto.sesion().usuarioId);
    await this.cerrar(sol, 'aprobada', null);
    if (sol.tipo === 'descuento_libre') {
      // Spec 006 (R-5): el cobro ya se hizo con el descuento; aprobar solo cierra la solicitud y lo deja en la bitácora.
      await this.bitacora.registrar({
        entidad: 'solicitud', entidadId: id, privadaId: this.privadaId, accion: 'aprobar', antes: { estado: 'pendiente' },
        despues: { estado: 'aprobada', ticketId: sol.ticketId, montoCentavos: sol.montoCentavos }, motivo: sol.motivo, usuarioId: sol.solicitadaPor, autorizoId: this.contexto.sesion().usuarioId,
      });
    }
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

  /** La solicitud por su id (no entre las más recientes de la bandeja: R-7). */
  private async una(id: string): Promise<SolicitudDto> {
    const f = await this.m.findOneByOrFail(Solicitud, { id, privadaId: this.privadaId });
    return (await this.armar([f]))[0];
  }

  // --- anulación aprobada ---

  private async anular(sol: Solicitud): Promise<void> {
    const s = this.contexto.sesion();
    // Spec 008 (F-3): la privada FOR SHARE primero; la modalidad no cambia hasta que termine la anulación.
    await modalidadBloqueada(this.m, this.privadaId);
    const ticket = await this.m.createQueryBuilder(Ticket, 't').setLock('pessimistic_write').where('t.id = :id', { id: sol.ticketId }).getOneOrFail();
    if (ticket.estado !== 'vigente') throw new ErrorApi(409, 'TICKET_NO_VIGENTE', 'El ticket ya no está vigente.', { detalles: { estado: ticket.estado } });
    const renglones = await this.m.find(TicketRenglon, { where: { ticketId: ticket.id } });
    const creados = await this.m.find(Tag, { where: { creadoPorTicketId: ticket.id } });
    // Spec 008 (R-6, R-7): en una privada por casa, la casa del ticket (la de su cuota, o la del titular) se bloquea FOR NO KEY UPDATE con sus
    // TAGs cubiertos antes que los demás TAGs, y al final se vuelve a espejar: lo que regrese un TAG cubierto no deja la casa dispareja.
    const cuota = renglones.find((r) => r.tipo === 'cuota_unidad' && r.unidadId);
    const casaId = cuota?.unidadId ?? (await this.casaDelTitular(ticket.titularId));
    if (casaId) await bloquearCasa(this.m, this.privadaId, casaId, 'escribir');
    const idsTags = [...new Set([...renglones.map((r) => r.tagId), ...creados.map((t) => t.id), ...creados.map((t) => t.reponeATagId)].filter((x): x is string => !!x))];
    if (idsTags.length) await this.m.createQueryBuilder(Tag, 't').setLock('pessimistic_write').where('t.id IN (:...ids)', { ids: idsTags }).getMany();

    const mes = (x: string | null): string | null => (x ? normalizarMes(x) : null);
    const motivoTag = `Se anuló el ticket ${ticket.folio}`;
    const quien = { usuarioId: sol.solicitadaPor, autorizoId: s.usuarioId };
    const ahora = () => ({ actualizadoEn: new Date(), actualizadoPor: s.usuarioId });
    for (const r of await this.calcularRegresos(ticket)) {
      const antes = await this.m.findOneByOrFail(Tag, { id: r.tagId });
      if (r.efecto === 'se_cancela') {
        // El TAG nuevo o el de la reposición que dio de alta este ticket (REQ-29); la fecha de baja la pone la base. Si era una
        // reposición, se deshace: el TAG ya no "reemplaza a" nadie (el anterior vuelve a su estado) y el vínculo queda en la bitácora.
        const repuesto = antes.reponeATagId ? await this.m.findOneBy(Tag, { id: antes.reponeATagId }) : null;
        await this.m.update(Tag, { id: r.tagId }, { estadoAdmin: 'cancelado', motivoEstado: 'anulación', reponeATagId: null, ...ahora() });
        await this.bitacora.registrar({
          entidad: 'tag', entidadId: r.tagId, privadaId: this.privadaId, accion: 'cancelar',
          antes: { estadoAdmin: antes.estadoAdmin, ...(repuesto ? { reponeA: repuesto.numero } : {}) }, despues: { estadoAdmin: 'cancelado' }, motivo: motivoTag, ...quien,
        });
        continue;
      }
      const cambios: Partial<Tag> = { pagadoHasta: primerDia(r.pagadoHasta), ...ahora() };
      // Solo vuelve a `cancelado` el que estaba sacado al reponerse (D-6): conserva de motivo `sacado`, como los migrados.
      if (r.efecto === 'vuelve_a_estado') Object.assign(cambios, { estadoAdmin: r.estadoAdminNuevo as string, motivoEstado: r.estadoAdminNuevo === 'cancelado' ? 'sacado' : null });
      await this.m.update(Tag, { id: r.tagId }, cambios as object);
      if (mes(antes.pagadoHasta) !== r.pagadoHasta) {
        await this.bitacora.registrar({
          entidad: 'tag', entidadId: r.tagId, privadaId: this.privadaId, accion: 'regresar_pagado_hasta',
          antes: { pagadoHasta: mes(antes.pagadoHasta) }, despues: { pagadoHasta: r.pagadoHasta }, motivo: sol.motivo, ...quien,
        });
      }
      if (r.efecto === 'vuelve_a_estado') {
        // Excepción explícita a "un CANCELADO no se reintegra" (REQ-29): se deshace la reposición.
        await this.bitacora.registrar({
          entidad: 'tag', entidadId: r.tagId, privadaId: this.privadaId, accion: 'revertir_reposicion',
          antes: { estadoAdmin: antes.estadoAdmin, pagadoHasta: mes(antes.pagadoHasta) }, despues: { estadoAdmin: r.estadoAdminNuevo, pagadoHasta: r.pagadoHasta }, motivo: motivoTag, ...quien,
        });
      }
    }
    if (cuota) {
      await this.m.update(Unidad, { id: cuota.unidadId as string }, { pagadoHasta: cuota.pagadoHastaAnterior, ...ahora() });
      await this.bitacora.registrar({
        entidad: 'unidad', entidadId: cuota.unidadId as string, privadaId: this.privadaId, accion: 'regresar_pagado_hasta',
        antes: { pagadoHasta: mes(cuota.hastaMes) }, despues: { pagadoHasta: mes(cuota.pagadoHastaAnterior) }, motivo: sol.motivo, ...quien,
      });
    }
    if (casaId) await espejarCasa(this.m, this.privadaId, [casaId], s.usuarioId);
    await this.m.update(Ticket, { id: ticket.id }, { estado: 'anulado', anuladoEn: new Date(), anuladoPor: sol.solicitadaPor, anuladoMotivo: sol.motivo, anuladoAutorizoPor: s.usuarioId, actualizadoEn: new Date(), actualizadoPor: s.usuarioId });
    await this.bitacora.registrar({
      entidad: 'ticket', entidadId: ticket.id, privadaId: this.privadaId, accion: 'anular', antes: { estado: 'vigente', folio: ticket.folio }, despues: { estado: 'anulado', folio: ticket.folio },
      motivo: sol.motivo, usuarioId: sol.solicitadaPor, autorizoId: s.usuarioId,
    });
  }
}
