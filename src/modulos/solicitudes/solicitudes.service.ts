import { Inject, Injectable } from '@nestjs/common';
import { In, QueryFailedError } from 'typeorm';
import type { Config } from '../../comun/config';
import { ErrorApi } from '../../comun/error-api';
import { normalizarMes, periodoDe, type Mes } from '../../core/meses';
import { razonNoAutorizable } from '../../core/autorizacion';
import { puede } from '../../core/matriz';
import { ErrorNegocio } from '../../core/errores';
import {
  decidirReembolso, partirSugerido, RENGLONES_REEMBOLSABLES, repartirEnLinea, sugerirReembolso, type ObjetivoReembolso, type ReembolsoDecidido, type SugeridoPartido, type TicketReembolsable,
} from '../../core/reembolso';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { CONFIG } from '../../db/db.module';
import { PagosDb } from '../../db/pagos';
import { aDevolverSpei, importeDelPago, varianteDevolucion, type MedioPago } from '../../core/pago-en-linea';
import { CierreCaja, DevolucionTicket, Gasto, Privada, Reembolso, Solicitud, Tag, Ticket, TicketRenglon, Titular, Unidad, Usuario } from '../../db/entidades';
import { BitacoraService } from '../bitacora/bitacora.service';
import { aplicarAjusteAprobado } from '../cierres/ajuste';
import { cancelarGastoAprobado } from '../gastos/cancelacion';
import { candadoCierreCompartido, candadoCierreExclusivo, exigirCajaAbierta } from '../gastos/cierre-del-dia';
import { plazoParaAnular } from '../cobro/anulado';
import { cubiertoPorCasa } from '../../core/casa';
import { anularFactura } from '../cobro/factura-ticket';
import { decidirDevolucion, type Devolucion, PLAZO_ANULACION_HORAS } from '../../core/saldo-anulacion';
import type { EstadoAdmin, Metodo, TipoTitular } from '../../core/tipos';
import { contextoEstado } from '../titulares/estado-tags';
import {
  aplicarSuspensionCasa, bloquearSuspensionCasa, bloquearSuspensionTag, suspenderTag, type QuienSuspende, type SuspensionCasaBloqueada, type SuspensionTagBloqueada,
} from '../titulares/suspension';
import { bloquearCasa, espejarCasa, modalidadBloqueada, modalidadCobro, tagsCubiertos } from '../unidades/casa';
import { autoaprueba, registrarAprobacionAutomatica, resueltaAlNacer } from './autoaprobacion';
import { consultaHistorial } from './historial';
import type {
  AprobarDto, ConsultaHistorialDto, ConsultaSolicitudesDto, DevolucionDto, DevolucionEnLineaSolicitudDto, HistorialSolicitudesDto, ListaSolicitudesDto, RechazarDto, ReembolsoAprobarDto, RegresoCasaDto, RegresoDto, RegresosAnulacionDto, SolicitudCreadaDto, SolicitudDto,
  SugeridoReembolsoDto, SuspensionSolicitadaDto,
} from './solicitudes.dto';

const ACTIVACION_RETIRADA = () =>
  new ErrorApi(422, 'ACTIVACION_RETIRADA', 'La activación de reposiciones se retiró. Cambie el estado del TAG desde su ficha.');
const NO_ENCONTRADO = () => new ErrorApi(404, 'NO_ENCONTRADO', 'No se encontró lo que buscas.');
const NO_ANULABLE = (estado: string) => new ErrorApi(422, 'TICKET_NO_ANULABLE', 'Solo se anulan tickets vigentes.', { detalles: { estado } });
const MOTIVO_REQUERIDO = (mensaje: string) => new ErrorApi(422, 'MOTIVO_REQUERIDO', mensaje);
const lleno = (x: string | undefined): x is string => typeof x === 'string' && x.trim() !== '';
const LINEAS_DE_TAG = ['mensual', 'anual', 'ciclo'];
const primerDia = (m: string | null): string | null => (m ? `${m}-01` : null);
const esDuplicado = (e: unknown): boolean => e instanceof QueryFailedError && (e.driverError as { code?: string }).code === '23505';
/** Spec 025: un pago en línea abierto del TAG o la casa; si entra después de suspender, ya no aplicaría y quedaría por reembolsar. */
const PAGO_EN_CURSO = (casa: boolean, spei: boolean) =>
  new ErrorApi(
    409, 'PAGO_EN_CURSO',
    `${casa ? 'Esa casa' : 'Ese TAG'} tiene un pago en línea en curso${spei ? ' (una referencia de transferencia SPEI que todavía puede recibir el dinero)' : ''}. `
    + 'Espera a que se aplique o venza, o pide al residente que cancele la referencia, y vuelve a intentarlo.',
  );
const SUSPENSION_PENDIENTE = (casa: boolean) =>
  new ErrorApi(409, 'SOLICITUD_PENDIENTE', `${casa ? 'Esa casa' : 'Ese TAG'} ya tiene una solicitud de suspensión pendiente.`);


/** Solicitudes de anulación (y las de activación de reposición que quedaron de antes de la 003), con la regla de dos personas (REQ-51, REQ-72, REQ-86, D-4), de la que el administrador queda exento (spec 035: sus solicitudes nacen aprobadas). */
@Injectable()
export class SolicitudesService {
  constructor(
    private readonly contexto: ContextoSolicitud,
    private readonly bitacora: BitacoraService,
    @Inject(CONFIG) private readonly config: Config,
    private readonly pagos: PagosDb,
  ) {}

  private get m() {
    return this.contexto.manager();
  }
  private get privadaId(): string {
    return this.contexto.sesion().privadaActivaId as string;
  }

  // --- solicitar la anulación (cajero, supervisor o administrador solicitan) ---

  async solicitarAnulacion(ticketId: string, motivo: string | undefined, devolucion?: DevolucionDto): Promise<SolicitudCreadaDto> {
    const s = this.contexto.sesion();
    // Cualquier usuario de caja solicita la anulación de un ticket de su privada (matriz); autorizar es de otra persona.
    if (!(await this.m.existsBy(Ticket, { id: ticketId, privadaId: this.privadaId }))) throw NO_ENCONTRADO();
    if (!lleno(motivo)) throw MOTIVO_REQUERIDO('La anulación necesita un motivo.');
    // Spec 035 (R1): el administrador anula en el mismo momento; sin segunda persona, la solicitud nace aprobada.
    if (autoaprueba(s.rol)) return this.anularAlSolicitar(ticketId, motivo.trim(), devolucion);
    // Spec 043: con los candados de anular. Un cobro en curso del mismo TAG termina antes (y aquí ya se ve) o espera y encuentra la solicitud
    // (409 `ANULACION_PENDIENTE`): no quedan los dos, que atorarían la aprobación con `ANULAR_POSTERIOR_PRIMERO`.
    const { ticket } = await this.bloquearAnulacion(ticketId, NO_ANULABLE);
    await this.exigirPlazo(ticket);
    if (await this.m.existsBy(Solicitud, { ticketId, tipo: 'anulacion', estado: 'pendiente' })) {
      throw new ErrorApi(409, 'SOLICITUD_PENDIENTE', 'Ese ticket ya tiene una solicitud de anulación pendiente.');
    }
    const pedida = this.devolucionDe(ticket, devolucion);
    const { regresos, regresoCasa } = await this.calcularRegresos(ticket);
    const id = (await this.m.insert(Solicitud, {
      empresaId: s.empresaId as string, privadaId: this.privadaId, tipo: 'anulacion', estado: 'pendiente', ticketId, motivo: motivo.trim(),
      devolucionCentavos: pedida?.montoCentavos ?? null, devolucionMetodo: pedida?.metodo ?? null,
      solicitadaPor: s.usuarioId, registroDineroPor: ticket.cajeroId, creadoPor: s.usuarioId,
    })).identifiers[0].id as string;
    await this.bitacora.registrar({ entidad: 'solicitud', entidadId: id, privadaId: this.privadaId, accion: 'solicitar_anulacion', despues: { ticketId, folio: ticket.folio, ...(pedida ? { devolucion: pedida } : {}) }, motivo: motivo.trim() });
    return { solicitudId: id, regresos, regresoCasa, estado: 'pendiente' };
  }

  /** Spec 043: 48 horas desde que se emitió para pedir la anulación, en todos los roles; aprobarla no vence. Un pago en línea no tiene plazo. */
  private async exigirPlazo(ticket: Ticket): Promise<void> {
    const plazo = await plazoParaAnular(this.m, ticket);
    if (plazo.vencido) {
      throw new ErrorApi(422, 'ANULACION_FUERA_DE_PLAZO', `Ya no se puede anular el ticket ${ticket.folio}: pasaron más de ${PLAZO_ANULACION_HORAS} horas desde que se emitió.`, {
        detalles: { folio: ticket.folio, hasta: (plazo.hasta as Date).toISOString() },
      });
    }
  }

  /** Spec 043: lo que se devuelve al anular, ya validado contra el total; nulo en un pago en línea (Openpay devuelve todo) y en una entrega en $0 (spec 042). */
  private devolucionDe(ticket: Ticket, d: DevolucionDto | undefined): Devolucion | null {
    // No entró dinero: no hay qué decidir ni saldo que conservar. Si aun así piden devolver algo, es 422 `DEVOLUCION_EXCEDE`.
    if (ticket.metodo !== 'en_linea' && ticket.totalCentavos === 0) {
      if (d) decidirDevolucion(0, d);
      return null;
    }
    if (ticket.metodo !== 'en_linea') return decidirDevolucion(ticket.totalCentavos, d);
    if (d) throw new ErrorApi(422, 'DEVOLUCION_NO_APLICA', 'Un pago en línea se devuelve completo por Openpay: no se elige la devolución.');
    return null;
  }

  /**
   * Spec 035: la anulación de un administrador. Los candados del efecto (`bloquearAnulacion`: el mismo orden que al aprobar) van ANTES de
   * insertar la solicitud: el INSERT toma un KEY SHARE del ticket por su FK, y con dos clics cada uno tendría el suyo y los dos esperarían
   * el FOR UPDATE (deadlock 40P01, 500). Así el segundo clic espera, ve el ticket ya anulado y recibe 422 `TICKET_NO_ANULABLE`.
   */
  private async anularAlSolicitar(ticketId: string, motivo: string, devolucion: DevolucionDto | undefined): Promise<SolicitudCreadaDto> {
    const s = this.contexto.sesion();
    // Spec 043: una devolución mueve dinero del día; el candado COMPARTIDO del cierre va antes de todo bloqueo, como en un reembolso (019).
    if ((devolucion?.montoCentavos ?? 0) > 0) await candadoCierreCompartido(this.m, this.privadaId);
    const bloqueo = await this.bloquearAnulacion(ticketId, NO_ANULABLE);
    const { ticket } = bloqueo;
    await this.exigirPlazo(ticket);
    if (await this.m.existsBy(Solicitud, { ticketId, tipo: 'anulacion', estado: 'pendiente' })) {
      throw new ErrorApi(409, 'SOLICITUD_PENDIENTE', 'Ese ticket ya tiene una solicitud de anulación pendiente de otra persona: apruébala en Solicitudes.');
    }
    const decidida = this.devolucionDe(ticket, devolucion);
    const calculados = await this.calcularRegresos(ticket);
    const { regresos, regresoCasa } = calculados;
    const id = (await this.m.insert(Solicitud, {
      empresaId: s.empresaId as string, privadaId: this.privadaId, tipo: 'anulacion', ...resueltaAlNacer(s.usuarioId), ticketId, motivo,
      devolucionCentavos: decidida?.montoCentavos ?? null, devolucionMetodo: decidida?.metodo ?? null,
      solicitadaPor: s.usuarioId, registroDineroPor: ticket.cajeroId, creadoPor: s.usuarioId,
    })).identifiers[0].id as string;
    await this.bitacora.registrar({ entidad: 'solicitud', entidadId: id, privadaId: this.privadaId, accion: 'solicitar_anulacion', despues: { ticketId, folio: ticket.folio, ...(decidida ? { devolucion: decidida } : {}) }, motivo });
    await this.aplicarAnulacion(await this.m.findOneByOrFail(Solicitud, { id }), bloqueo, calculados, decidida);
    await registrarAprobacionAutomatica(this.bitacora, { solicitudId: id, privadaId: this.privadaId, usuarioId: s.usuarioId, motivo, despues: { ticketId, folio: ticket.folio } });
    return { solicitudId: id, regresos, regresoCasa, estado: 'aprobada' };
  }

  /**
   * `GET /tickets/:id/regresos` (spec 035): qué le pasaría a cada TAG si se anulara el ticket, sin escribir nada y con las mismas reglas
   * que `solicitar-anulacion` (404, 422 `TICKET_NO_ANULABLE`, 409 `TICKET_CON_REEMBOLSO`, 409 `ANULAR_POSTERIOR_PRIMERO`…), para que el
   * formulario del administrador muestre el efecto antes de confirmar.
   */
  async vistaPreviaAnulacion(ticketId: string): Promise<RegresosAnulacionDto> {
    const ticket = await this.m.findOneBy(Ticket, { id: ticketId, privadaId: this.privadaId });
    if (!ticket) throw NO_ENCONTRADO();
    if (ticket.estado !== 'vigente') throw NO_ANULABLE(ticket.estado);
    await this.exigirPlazo(ticket);
    await this.sinReembolso(ticket);
    return await this.calcularRegresos(ticket);
  }

  /**
   * Spec 019: un ticket del que salió un reembolso no se anula (409 `TICKET_CON_REEMBOLSO`): esos meses ya se devolvieron. Se llama al
   * solicitar la anulación (aviso temprano) y dos veces al aprobarla: antes de los candados (falla rápido) y de nuevo DESPUÉS de bloquear
   * la casa y los TAGs del ticket. Un reembolso en curso tiene bloqueado su TAG (o su casa) desde antes de leer los tickets hasta su
   * commit; la anulación espera en ese candado y, en READ COMMITTED, la segunda lectura ya ve el reembolso confirmado. El candado del
   * ticket no basta: el reembolso no lo toma.
   */
  private async sinReembolso(ticket: Ticket): Promise<void> {
    const [r]: { id: string }[] = await this.m.query('SELECT id FROM reembolsos WHERE privada_id = $1 AND ticket_ids @> ARRAY[$2]::uuid[] LIMIT 1', [this.privadaId, ticket.id]);
    if (r) {
      throw new ErrorApi(409, 'TICKET_CON_REEMBOLSO', `Del ticket ${ticket.folio} salió un reembolso por suspensión: ya no se puede anular.`, { detalles: { reembolsoId: r.id } });
    }
    // T-0 019: tampoco uno del que salió una devolución a la tarjeta (pendiente, hecha o retenida).
    const [d]: { id: string }[] = await this.m.query('SELECT id FROM pagos_en_linea_devoluciones WHERE privada_id = $1 AND ticket_id = $2 LIMIT 1', [this.privadaId, ticket.id]);
    if (d) {
      throw new ErrorApi(409, 'TICKET_CON_REEMBOLSO', `Del ticket ${ticket.folio} salió una devolución a la tarjeta por suspensión: ya no se puede anular.`, { detalles: { devolucionId: d.id } });
    }
  }

  // --- solicitar la suspensión (spec 019, T-0 complementario: cualquier usuario de caja la pide; la aprueba otra persona) ---

  /**
   * Con las mismas reglas y candados que el cambio directo de la #71 (`bloquearSuspensionTag` / `bloquearSuspensionCasa`): motivo
   * (la justificación), sin adeudo, TAG activo con cobro, `SUSPENDER_POR_CASA` / `SUSPENDER_POR_TAG`. A lo más una pendiente por TAG o
   * casa (409 `SOLICITUD_PENDIENTE`). Sin `registro_dinero_por`: aprueba cualquier supervisor o administrador que no la pidió.
   */
  async solicitarSuspension(objetivo: ObjetivoReembolso, motivo: string | undefined, reembolso?: ReembolsoAprobarDto): Promise<SuspensionSolicitadaDto> {
    const s = this.contexto.sesion();
    // Spec 035 (R1, R2): el administrador suspende en el mismo momento y decide aquí el reembolso; los demás roles no lo mandan (400).
    if (autoaprueba(s.rol)) return this.suspenderAlSolicitar(objetivo, motivo, reembolso);
    if (reembolso) {
      throw new ErrorApi(400, 'VALIDACION', 'Hay datos inválidos en la solicitud.', { campos: [{ campo: 'reembolso', codigo: 'invalido', mensaje: 'El reembolso lo decide quien aprueba la suspensión.' }] });
    }
    const casa = 'unidadId' in objetivo;
    const b = casa
      ? await bloquearSuspensionCasa(this.m, this.privadaId, this.config, objetivo.unidadId, 'suspender', { motivo })
      : await bloquearSuspensionTag(this.m, this.privadaId, this.config, objetivo.tagId, 'suspender', { motivo });
    await this.sinPagoEnCurso(casa ? { unidadId: 'unidad' in b ? b.unidad.id : objetivo.unidadId } : { tagId: 'tag' in b ? b.tag.id : objetivo.tagId });
    const destino = casa ? { unidadId: objetivo.unidadId } : { tagId: objetivo.tagId };
    if (await this.m.existsBy(Solicitud, { ...destino, tipo: 'suspension', estado: 'pendiente' })) throw SUSPENSION_PENDIENTE(casa);
    let id: string;
    try {
      id = (await this.m.insert(Solicitud, {
        empresaId: s.empresaId as string, privadaId: this.privadaId, tipo: 'suspension', estado: 'pendiente', ...destino, motivo: b.motivo,
        solicitadaPor: s.usuarioId, registroDineroPor: null, creadoPor: s.usuarioId,
      })).identifiers[0].id as string;
    } catch (e) {
      if (esDuplicado(e)) throw SUSPENSION_PENDIENTE(casa);
      throw e;
    }
    const pagadoHasta = 'unidad' in b ? b.unidad.pagadoHasta : b.tag.pagadoHasta;
    await this.registrarEnObjetivo(objetivo, 'solicitar_suspension', { solicitudId: id }, b.motivo, {});
    return { solicitudId: id, sugerido: sugeridoDto(await this.sugerido(objetivo, pagadoHasta, b.h)), estado: 'pendiente' };
  }

  /**
   * Spec 035: la suspensión de un administrador, con su reembolso, en una sola operación. Toma los candados de aprobar una suspensión
   * (`prepararSuspension`: el del cierre si hay parte en caja, los pagos en línea, `candadoPrivada`, la privada, el TAG o la casa) ANTES de
   * insertar la solicitud, valida la decisión (`REEMBOLSO_REQUERIDO`, `SUGERIDO_CAMBIO`…), y solo entonces inserta, reembolsa y suspende.
   * Cualquier error revierte todo: no queda solicitud, reembolso, devolución ni bitácora.
   */
  private async suspenderAlSolicitar(objetivo: ObjetivoReembolso, motivo: string | undefined, decision: ReembolsoAprobarDto | undefined): Promise<SuspensionSolicitadaDto> {
    const s = this.contexto.sesion();
    const casa = 'unidadId' in objetivo;
    // El candado COMPARTIDO del cierre va antes de todo bloqueo de fila, y solo con parte en caja (como `aprobar`).
    if ((decision?.montoCentavos ?? 0) > 0) await candadoCierreCompartido(this.m, this.privadaId);
    const p = await this.prepararSuspension(objetivo, motivo);
    const r = decidirReembolso(p.sugerido, decision);
    const destino = casa ? { unidadId: objetivo.unidadId } : { tagId: objetivo.tagId };
    if (await this.m.existsBy(Solicitud, { ...destino, tipo: 'suspension', estado: 'pendiente' })) {
      throw new ErrorApi(409, 'SOLICITUD_PENDIENTE', `${casa ? 'Esa casa' : 'Ese TAG'} ya tiene una solicitud de suspensión pendiente de otra persona: apruébala en Solicitudes.`);
    }
    const motivoFinal = p.b.motivo;
    const id = (await this.m.insert(Solicitud, {
      empresaId: s.empresaId as string, privadaId: this.privadaId, tipo: 'suspension', ...resueltaAlNacer(s.usuarioId), ...destino, motivo: motivoFinal,
      solicitadaPor: s.usuarioId, registroDineroPor: null, creadoPor: s.usuarioId,
    })).identifiers[0].id as string;
    await this.registrarEnObjetivo(objetivo, 'solicitar_suspension', { solicitudId: id }, motivoFinal, {});
    const sol = await this.m.findOneByOrFail(Solicitud, { id });
    await this.ejecutarSuspension(sol, objetivo, p, r, { usuarioId: s.usuarioId, autorizoId: s.usuarioId });
    await registrarAprobacionAutomatica(this.bitacora, { solicitudId: id, privadaId: this.privadaId, usuarioId: s.usuarioId, motivo: motivoFinal, despues: await this.detalleDeSuspension(sol) });
    return { solicitudId: id, sugerido: sugeridoDto(p.sugerido), estado: 'aprobada' };
  }

  /**
   * `GET /tags|unidades/:id/reembolso-sugerido` (spec 035): el sugerido de ESTE momento, para que el formulario de suspensión del
   * administrador pida la decisión antes de enviar. Solo lee (sin candados): al enviar se recalcula con ellos y, si cambió,
   * 409 `SUGERIDO_CAMBIO`. 404 si el TAG o la casa no existen en la privada.
   */
  async reembolsoSugerido(objetivo: ObjetivoReembolso): Promise<SugeridoReembolsoDto> {
    const pagadoHasta = 'tagId' in objetivo
      ? (await this.m.findOneBy(Tag, { id: objetivo.tagId, privadaId: this.privadaId }))?.pagadoHasta
      : (await this.m.findOneBy(Unidad, { id: objetivo.unidadId, privadaId: this.privadaId }))?.pagadoHasta;
    if (pagadoHasta === undefined) throw NO_ENCONTRADO();
    return sugeridoDto(await this.sugerido(objetivo, pagadoHasta, await this.periodoHoy()));
  }

  /**
   * El sugerido partido en caja y en línea (T-0 019): el de `core/reembolso.ts` con los cargos en línea de sus tickets `en_linea` (tope
   * por cargo, parte retenida en 0). Al aprobar, `bloqueados` son los pagos ya tomados FOR UPDATE antes que la privada: si un ticket en
   * línea del sugerido no está entre ellos (lo creó una confirmación entre los dos candados), 409 `SUGERIDO_CAMBIO`.
   */
  private async sugerido(objetivo: ObjetivoReembolso, pagadoHasta: string | null, h: Mes, bloqueados?: readonly string[]): Promise<SugeridoPartido> {
    const tickets = await this.ticketsReembolsables(objetivo);
    const s = sugerirReembolso(objetivo, pagadoHasta, h, tickets);
    const enLinea = tickets.filter((t) => t.metodo === 'en_linea' && s.ticketIds.includes(t.id)).map((t) => t.id);
    const cargos = await this.pagos.cargosEnLinea(this.m, this.privadaId, enLinea);
    const partido = partirSugerido(s, tickets, cargos);
    if (bloqueados && cargos.some((c) => !bloqueados.includes(c.pagoId))) {
      throw new ErrorNegocio('SUGERIDO_CAMBIO', 'El reembolso sugerido cambió mientras revisabas. Revisa el nuevo antes de aprobar.', { sugeridoCentavos: partido.centavos });
    }
    return partido;
  }

  /** Los tickets VIGENTES con algún renglón del TAG o de la casa (`soloEnLinea`: solo los `en_linea`), sin repetir. */
  private async idsTickets(objetivo: ObjetivoReembolso, soloEnLinea: boolean): Promise<string[]> {
    const [cond, id] = 'tagId' in objetivo ? ["r.tag_id = $2 AND r.tipo IN ('mensual', 'anual', 'ciclo')", objetivo.tagId] : ["r.unidad_id = $2 AND r.tipo = 'cuota_unidad'", objetivo.unidadId];
    const filas: { id: string }[] = await this.m.query(
      `SELECT DISTINCT r.ticket_id AS id FROM ticket_renglones r JOIN tickets t ON t.id = r.ticket_id
       WHERE r.privada_id = $1 AND ${cond} AND t.estado = 'vigente'${soloEnLinea ? " AND t.metodo = 'en_linea'" : ''}`,
      [this.privadaId, id],
    );
    return filas.map((f) => f.id);
  }

  /**
   * Los tickets VIGENTES con algún renglón del TAG (mensual, anual, ciclo) o de la casa (cuota), con todos sus renglones de mensualidad:
   * el descuento del ticket se reparte entre ellos (`core/reembolso.ts`).
   */
  private async ticketsReembolsables(objetivo: ObjetivoReembolso): Promise<TicketReembolsable[]> {
    const ids = await this.idsTickets(objetivo, false);
    if (ids.length === 0) return [];
    const tickets = await this.m.find(Ticket, { where: { id: In(ids) } });
    const renglones = await this.m.find(TicketRenglon, { where: { ticketId: In(ids), tipo: In([...RENGLONES_REEMBOLSABLES]) } });
    return tickets.map((t) => ({
      id: t.id, folio: t.folio, en: t.creadoEn.toISOString(), ajusteCentavos: t.ajusteCentavos, descuentoCentavos: t.descuentoCentavos, descuento: t.descuentoDetalle,
      ivaBp: t.ivaBp, ivaCentavos: t.ivaCentavos, metodo: t.metodo as Metodo,
      renglones: renglones
        .filter((r) => r.ticketId === t.id && r.desdeMes && r.hastaMes)
        .map((r) => ({ tipo: r.tipo as TicketReembolsable['renglones'][number]['tipo'], tagId: r.tagId, unidadId: r.unidadId, desdeMes: r.desdeMes as string, hastaMes: r.hastaMes as string, mesesCubiertos: r.mesesCubiertos ?? 0, importeCentavos: r.importeCentavos })),
    }));
  }

  /** Una entrada de bitácora en el TAG, o en la casa y en cada TAG que cubre (así sale en el historial de cada titular). */
  private async registrarEnObjetivo(objetivo: ObjetivoReembolso, accion: string, despues: Record<string, unknown>, motivo: string, quien: Partial<QuienSuspende>): Promise<void> {
    const autor = quien.autorizoId ? { usuarioId: quien.usuarioId, autorizoId: quien.autorizoId } : {};
    if ('tagId' in objetivo) {
      await this.bitacora.registrar({ entidad: 'tag', entidadId: objetivo.tagId, privadaId: this.privadaId, accion, despues, motivo, ...autor });
      return;
    }
    const unidad = await this.m.findOneByOrFail(Unidad, { id: objetivo.unidadId });
    await this.bitacora.registrar({ entidad: 'unidad', entidadId: unidad.id, privadaId: this.privadaId, accion, despues, motivo, ...autor });
    for (const t of await tagsCubiertos(this.m, this.privadaId, [unidad.id])) {
      await this.bitacora.registrar({ entidad: 'tag', entidadId: t.id, privadaId: this.privadaId, accion, despues: { ...despues, unidadId: unidad.id, clave: unidad.clave }, motivo, ...autor });
    }
  }

  /**
   * Qué le pasa a cada TAG al anular el ticket (REQ-29, REQ-72): el pagado hasta que regresa, los TAGs que el ticket dio de alta se
   * cancelan y el TAG repuesto vuelve a su estado. 409 si otro ticket vigente paga meses posteriores de esos TAGs o repone un
   * TAG que este ticket creó. Ordenado por número de TAG.
   */
  private async calcularRegresos(ticket: Ticket): Promise<RegresosAnulacionDto> {
    const renglones = await this.m.find(TicketRenglon, { where: { ticketId: ticket.id } });
    const lineas = renglones.filter((r) => LINEAS_DE_TAG.includes(r.tipo) && r.tagId);
    const creados = await this.m.find(Tag, { where: { creadoPorTicketId: ticket.id } });
    const cuota = renglones.find((r) => r.tipo === 'cuota_unidad' && r.unidadId);
    if (lineas.length === 0 && creados.length === 0 && !cuota) return { regresos: [], regresoCasa: null };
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
         WHERE r2.privada_id = $1 AND r2.unidad_id = $2 AND r2.tipo = 'cuota_unidad' AND t2.estado = 'vigente' AND t2.id <> $3 AND t2.folio > $5 AND r2.hasta_mes >= $4
         ORDER BY t2.folio LIMIT 1`,
        [this.privadaId, cuota.unidadId, ticket.id, cuota.desdeMes, ticket.folio],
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
         WHERE t2.estado = 'vigente' AND t2.id <> $1 AND t2.folio > $3 AND r2.tipo = ANY ($2) AND r2.hasta_mes >= r1.desde_mes
         ORDER BY t2.folio LIMIT 1`,
        [ticket.id, LINEAS_DE_TAG, ticket.folio],
      );
      if (posterior) this.bloquear(posterior);
      // Spec 038 (D): un TAG repuesto hereda el pagado hasta del anterior; anular un cobro del anterior con su reposición vigente dejaría pagado al
      // nuevo sin ticket que lo respalde. Si la casa cubre al titular, el pagado hasta es de la casa y la reposición no lo hereda: queda como siempre.
      if (!(await this.casaDelTitular(ticket.titularId))) {
        const [repuesto]: { folio: string; tag_id: string; numero: string }[] = await this.m.query(
          `SELECT t2.folio, a.id AS tag_id, a.numero FROM tags g
           JOIN tags a ON a.id = g.repone_a_tag_id
           JOIN ticket_renglones r2 ON r2.tag_id = g.id AND r2.tipo = 'reposicion'
           JOIN tickets t2 ON t2.id = r2.ticket_id
           WHERE g.privada_id = $1 AND g.repone_a_tag_id = ANY ($2::uuid[]) AND t2.estado = 'vigente' AND t2.folio > $3
           ORDER BY t2.folio LIMIT 1`,
          [this.privadaId, [...new Set(lineas.map((l) => l.tagId as string))], ticket.folio],
        );
        if (repuesto) {
          throw new ErrorApi(409, 'ANULAR_POSTERIOR_PRIMERO', `Primero hay que anular el ticket ${repuesto.folio}, que repuso el TAG ${repuesto.numero}.`, {
            detalles: { folioPosterior: Number(repuesto.folio), tagId: repuesto.tag_id },
          });
        }
      }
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
    let regresoCasa: RegresoCasaDto | null = null;
    // Spec 008 (R-6): la casa regresa a lo que tenía antes de la cuota, y con ella (espejo) los TAGs que cubre hoy.
    if (cuota) {
      // Spec 036: si la cuota reactivó la casa, vuelve suspendida (S0) y con el pagado hasta que tenía suspendida, no el recalculado.
      // Una suspensión más nueva que el ticket (la casa ya volvió a suspenderse) manda: anular no la pisa, solo regresa el pagado hasta de antes de cobrar.
      const unidad = await this.m.findOneByOrFail(Unidad, { id: cuota.unidadId as string });
      const recuperaCasa = !!cuota.suspendidoDesdeAnterior && !unidad.suspendidaDesde;
      // Spec 039: si la cuota no devuelve la suspensión, anular nunca sube el pagado hasta de la casa (ni el de sus TAGs, que es el mismo valor).
      const anterior = recuperaCasa ? this.mesAnterior(cuota, true) : this.sinSubir(this.mesAnterior(cuota, false), unidad.pagadoHasta);
      const suspendidoDesde = recuperaCasa ? normalizarMes(cuota.suspendidoDesdeAnterior as string) : null;
      regresoCasa = { unidadId: unidad.id, clave: unidad.clave, pagadoHasta: anterior, suspendidoDesde };
      for (const t of await tagsCubiertos(this.m, this.privadaId, [cuota.unidadId as string])) {
        regresos.set(t.id, { tagId: t.id, numero: t.numero, pagadoHasta: anterior, efecto: 'regresa_pagado', estadoAdminNuevo: null, suspendidoDesde });
      }
    }
    const porTag = new Map<string, TicketRenglon>();
    for (const l of lineas) {
      const previo = porTag.get(l.tagId as string);
      if (!previo || (l.desdeMes as string) < (previo.desdeMes as string)) porTag.set(l.tagId as string, l);
    }
    // Spec 036: el renglón que guardó la reactivación del TAG (el primero de servicio) es el que manda al anular, aunque otro tenga el `desde` menor.
    const reanudo = new Map(lineas.filter((l) => l.suspendidoDesdeAnterior).map((l) => [l.tagId as string, l]));
    const idsAnteriores = creados.flatMap((t) => (t.reponeATagId ? [t.reponeATagId] : []));
    const idsTags = [...porTag.keys(), ...idsAnteriores];
    const tags = idsTags.length ? await this.m.find(Tag, { where: { id: In(idsTags) } }) : [];
    const numero = (id: string) => tags.find((t) => t.id === id)?.numero as string;
    for (const [tagId, l] of porTag) {
      const marca = reanudo.get(tagId);
      // Un TAG que se canceló después del cobro sigue cancelado: no vuelve a la suspensión y su pagado hasta es el mes anterior al que cobró el ticket.
      const cancelado = tags.find((t) => t.id === tagId)?.estadoAdmin === 'cancelado';
      // Una suspensión más nueva que el ticket (el TAG ya volvió a suspenderse) manda: anular no la pisa.
      const recupera = marca && !cancelado && !tags.find((t) => t.id === tagId)?.suspendidoDesde;
      regresos.set(tagId, {
        tagId, numero: numero(tagId), efecto: 'regresa_pagado', estadoAdminNuevo: null,
        pagadoHasta: recupera ? this.mesAnterior(marca, true) : this.sinSubir(l.pagadoHastaAnterior ? normalizarMes(l.pagadoHastaAnterior) : null, tags.find((t) => t.id === tagId)?.pagadoHasta ?? null),
        suspendidoDesde: recupera ? normalizarMes(marca.suspendidoDesdeAnterior as string) : null,
      });
    }
    // El TAG repuesto vuelve al estado que tenía; sus meses (si el ticket también los cobró) regresan con él.
    for (const nuevo of creados.filter((t) => t.reponeATagId)) {
      const anterior = tags.find((t) => t.id === nuevo.reponeATagId) as Tag;
      // Spec 041: si el anterior ya se devolvió, se bloqueó o es de otra persona, no vuelve: se queda cancelado y la anulación procede.
      if (!anterior.asignacionActual) {
        const pagadoHasta = regresos.get(anterior.id)?.pagadoHasta ?? (anterior.pagadoHasta ? normalizarMes(anterior.pagadoHasta) : null);
        regresos.set(anterior.id, { tagId: anterior.id, numero: anterior.numero, efecto: 'no_regresa', estadoAdminNuevo: 'cancelado', suspendidoDesde: null, pagadoHasta });
        continue;
      }
      // Spec 017 (D-6): SACADO ya no existe; el que estaba sacado al reponerse vuelve a cancelado (con motivo `sacado`, al anular).
      const anteriorEstado = renglones.find((r) => r.tipo === 'reposicion' && r.tagId === nuevo.id)?.estadoAdminAnterior ?? 'activo';
      const estado = anteriorEstado === 'sacado' ? 'cancelado' : anteriorEstado;
      regresos.set(anterior.id, {
        tagId: anterior.id, numero: anterior.numero, efecto: 'vuelve_a_estado', estadoAdminNuevo: estado, suspendidoDesde: regresos.get(anterior.id)?.suspendidoDesde ?? null,
        pagadoHasta: regresos.get(anterior.id)?.pagadoHasta ?? (anterior.pagadoHasta ? normalizarMes(anterior.pagadoHasta) : null),
      });
    }
    // Los TAGs que el ticket dio de alta se cancelan (si alguien ya los canceló a mano, no queda nada que hacer).
    for (const t of creados.filter((x) => x.estadoAdmin !== 'cancelado')) {
      regresos.set(t.id, { tagId: t.id, numero: t.numero, pagadoHasta: null, efecto: 'se_cancela', estadoAdminNuevo: 'cancelado', suspendidoDesde: null });
    }
    return { regresos: [...regresos.values()].sort((x, y) => x.numero.localeCompare(y.numero)), regresoCasa };
  }

  /** Spec 036: el pagado hasta (AAAA-MM) al que vuelve el renglón: el que tenía suspendido si reactivó (puede ser nulo), si no, el de antes de cobrar. */
  private mesAnterior(r: TicketRenglon, recupera: boolean): string | null {
    const x = recupera ? r.pagadoHastaSuspendido : r.pagadoHastaAnterior;
    return x ? normalizarMes(x) : null;
  }

  /**
   * Spec 039: el pagado hasta (AAAA-MM) que regresa al anular sin devolver la suspensión nunca sube: el menor entre el de antes de cobrar y el de hoy.
   * Si el TAG o la casa se suspendió y reanudó en medio, perdió lo adelantado y el `pagado_hasta_anterior` del ticket ya no es cierto. Sin uno de los dos, no hay con qué comparar.
   */
  private sinSubir(anterior: string | null, actual: string | null): string | null {
    if (!anterior || !actual) return anterior;
    const hoy = normalizarMes(actual);
    return hoy < anterior ? hoy : anterior;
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

  /**
   * `GET /solicitudes/historial` (spec 035, R6): todas las resueltas de la privada, de cualquier persona (supervisor y administrador;
   * el cajero conserva «Mis solicitudes»), con el total que cumple los filtros. Nada se borra: es la bitácora de lo aprobado, también de
   * lo que el administrador aprobó al pedirlo. Las resueltas se arman sin recalcular nada (solo las pendientes llevan efecto o sugerido).
   */
  async historial(q: ConsultaHistorialDto): Promise<HistorialSolicitudesDto> {
    const pagina = q.pagina ?? 1;
    const tamano = q.tamano ?? 50;
    const privada = await this.m.findOneByOrFail(Privada, { id: this.privadaId });
    const consulta = consultaHistorial(this.m, this.privadaId, privada.zonaHoraria, q);
    const total = await consulta.clone().getCount();
    const filas = await consulta.skip((pagina - 1) * tamano).take(tamano).getMany();
    return { items: await this.armar(filas), total, pagina, tamano };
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
    const regresos = new Map<string, RegresosAnulacionDto>();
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
    // Spec 019: el TAG o la casa de una `suspension`, su sugerido (solo pendientes, calculado ahora) y su reembolso (aprobadas).
    const suspensiones = filas.filter((f) => f.tipo === 'suspension');
    const unidades = suspensiones.some((f) => f.unidadId) ? await this.m.find(Unidad, { where: { id: In(suspensiones.map((f) => f.unidadId).filter((x): x is string => !!x)) } }) : [];
    const tagsSusp = tags.filter((t) => suspensiones.some((f) => f.tagId === t.id));
    const titulares = tagsSusp.length ? await this.m.find(Titular, { where: { id: In([...new Set(tagsSusp.map((t) => t.titularId))]) } }) : [];
    const reembolsos = suspensiones.length ? await this.m.find(Reembolso, { where: { solicitudId: In(suspensiones.map((f) => f.id)) } }) : [];
    const h = suspensiones.length ? await this.periodoHoy() : '';
    const suspension = new Map<string, SolicitudDto['suspension']>();
    for (const f of suspensiones) {
      const tag = tags.find((t) => t.id === f.tagId);
      const unidad = unidades.find((u) => u.id === f.unidadId);
      const titular = tag ? titulares.find((x) => x.id === tag.titularId) : undefined;
      const pagadoHasta = (tag ? tag.pagadoHasta : unidad?.pagadoHasta) ?? null;
      const objetivo: ObjetivoReembolso = f.tagId ? { tagId: f.tagId } : { unidadId: f.unidadId as string };
      suspension.set(f.id, {
        objetivo: f.tagId ? 'tag' : 'casa', tagId: f.tagId, tagNumero: tag?.numero ?? null, unidadId: f.unidadId, unidadClave: unidad?.clave ?? null,
        titularId: titular?.id ?? null, titularNombre: titular?.nombre ?? null, pagadoHasta: pagadoHasta ? normalizarMes(pagadoHasta) : null,
        periodoEnCurso: h, sugerido: f.estado === 'pendiente' ? sugeridoDto(await this.sugerido(objetivo, pagadoHasta, h)) : null,
      });
    }
    // T-0 019: las devoluciones a la tarjeta de las suspensiones aprobadas.
    const devoluciones: { id: string; solicitud_id: string; pago_id: string; ticket_id: string; folio: string | null; monto: string; sugerido: string; estado: DevolucionEnLineaSolicitudDto['estado']; motivo: string | null; creado_en: Date; hecha_en: Date | null }[] =
      suspensiones.some((f) => f.estado === 'aprobada')
        ? await this.m.query(
          `SELECT d.id, d.solicitud_id, d.pago_id, d.ticket_id, k.folio::text AS folio, d.monto_centavos::text AS monto, d.sugerido_centavos::text AS sugerido, d.estado, d.motivo,
                  d.creado_en, d.hecha_en
             FROM pagos_en_linea_devoluciones d JOIN tickets k ON k.id = d.ticket_id WHERE d.privada_id = $1 AND d.solicitud_id = ANY($2::uuid[]) ORDER BY d.creado_en, d.id`,
          [this.privadaId, suspensiones.map((f) => f.id)],
        )
        : [];
    const devolucionesDe = (f: Solicitud): DevolucionEnLineaSolicitudDto[] =>
      devoluciones.filter((d) => d.solicitud_id === f.id).map((d) => ({
        id: d.id, pagoId: d.pago_id, ticketId: d.ticket_id, ticketFolio: d.folio === null ? null : Number(d.folio), montoCentavos: Number(d.monto), sugeridoCentavos: Number(d.sugerido), estado: d.estado, motivo: d.motivo,
        en: d.creado_en.toISOString(), hechaEn: d.hecha_en?.toISOString() ?? null,
      }));
    const reembolso = (f: Solicitud): SolicitudDto['reembolso'] => {
      const r = reembolsos.find((x) => x.solicitudId === f.id);
      return r
        ? { id: r.id, montoCentavos: r.montoCentavos, sugeridoCentavos: r.sugeridoCentavos, metodo: r.metodo, ticketIds: r.ticketIds, desde: normalizarMes(r.desdeMes), hasta: normalizarMes(r.hastaMes), meses: r.meses, en: r.creadoEn.toISOString() }
        : null;
    };
    // Spec 043: lo que se devolvió al aprobar una anulación (nada: monto 0).
    const aprobadas = filas.filter((f) => f.tipo === 'anulacion' && f.estado === 'aprobada');
    const devueltas = aprobadas.length ? await this.m.find(DevolucionTicket, { where: { solicitudId: In(aprobadas.map((f) => f.id)) } }) : [];
    const devolucionAprobada = (f: Solicitud): SolicitudDto['devolucionAprobada'] => {
      if (!aprobadas.includes(f) || !tickets.find((t) => t.id === f.ticketId)?.conservaCobro) return null;
      const d = devueltas.find((x) => x.solicitudId === f.id);
      return { montoCentavos: d?.montoCentavos ?? 0, metodo: d?.metodo ?? null };
    };
    return filas.map((f): SolicitudDto => ({
      id: f.id, tipo: f.tipo as SolicitudDto['tipo'], estado: f.estado as SolicitudDto['estado'], ticketId: f.ticketId,
      ticketFolio: tickets.find((t) => t.id === f.ticketId)?.folio ?? null, ticketEstado: tickets.find((t) => t.id === f.ticketId)?.estado ?? null,
      tagId: f.tagId, tagNumero: tags.find((t) => t.id === f.tagId)?.numero ?? null, montoCentavos: f.montoCentavos, descuento: descuento(f), gasto: gasto(f), cierreAjuste: cierreAjuste(f),
      suspension: suspension.get(f.id) ?? null, reembolso: reembolso(f), devolucionesEnLinea: devolucionesDe(f),
      devolucionPedida: f.devolucionCentavos === null ? null : { montoCentavos: f.devolucionCentavos, metodo: f.devolucionMetodo }, devolucionAprobada: devolucionAprobada(f),
      motivo: f.motivo, solicitadaPor: persona(f.solicitadaPor) as { id: string; nombre: string }, resueltaPor: persona(f.resueltaPor),
      resueltaEn: f.resueltaEn?.toISOString() ?? null, motivoRechazo: f.motivoRechazo, creadaEn: f.creadoEn.toISOString(),
      regresos: regresos.get(f.id)?.regresos ?? [],
      regresoCasa: regresos.get(f.id)?.regresoCasa ?? null,
      autorizable: f.estado === 'pendiente' && this.razonNoAutorizable(f, usuarios.find((u) => u.id === f.registroDineroPor)?.rol) === null,
      autoaprobada: f.estado === 'aprobada' && f.resueltaPor === f.solicitadaPor,
      ticketTotalCentavos: tickets.find((t) => t.id === f.ticketId)?.totalCentavos ?? null,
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

  /** Por qué el usuario de la sesión no puede autorizar la solicitud (principio 2, AC-71, AC-72); nulo si puede (`core/autorizacion.ts`). */
  private razonNoAutorizable(sol: Solicitud, rolCobrador: string | undefined): string | null {
    const s = this.contexto.sesion();
    return razonNoAutorizable({ usuarioId: s.usuarioId, rol: s.rol }, sol, rolCobrador);
  }

  async aprobar(id: string, dto: AprobarDto): Promise<SolicitudDto> {
    // Spec 011 (D-7): el candado exclusivo `cierre:` va antes de cualquier bloqueo de fila, incluida la solicitud FOR UPDATE de `paraResolver`.
    const previa = await this.m.findOneBy(Solicitud, { id, privadaId: this.privadaId });
    if (previa?.tipo === 'cierre_ajuste') await candadoCierreExclusivo(this.m, this.privadaId);
    // Spec 019: un reembolso mueve dinero del día; como el alta de un gasto, el candado COMPARTIDO del cierre va antes de todo bloqueo.
    if (previa?.tipo === 'suspension' && (dto.reembolso?.montoCentavos ?? 0) > 0) await candadoCierreCompartido(this.m, this.privadaId);
    if (previa?.tipo === 'anulacion' && (dto.devolucion?.montoCentavos ?? previa.devolucionCentavos ?? 0) > 0) await candadoCierreCompartido(this.m, this.privadaId); // spec 043
    const sol = await this.paraResolver(id, dto.credenciales);
    if (dto.reembolso && sol.tipo !== 'suspension') {
      throw new ErrorApi(400, 'VALIDACION', 'Hay datos inválidos en la solicitud.', { campos: [{ campo: 'reembolso', codigo: 'invalido', mensaje: 'El reembolso solo aplica a una solicitud de suspensión.' }] });
    }
    if (dto.devolucion && sol.tipo !== 'anulacion') {
      throw new ErrorApi(400, 'VALIDACION', 'Hay datos inválidos en la solicitud.', { campos: [{ campo: 'devolucion', codigo: 'invalido', mensaje: 'La devolución solo aplica a una solicitud de anulación.' }] });
    }
    if (sol.tipo === 'activacion_reposicion') throw ACTIVACION_RETIRADA();
    if (sol.tipo === 'suspension') await this.aprobarSuspension(sol, dto.reembolso);
    if (sol.tipo === 'anulacion') await this.anular(sol, dto.devolucion);
    if (sol.tipo === 'gasto_cancelacion') await cancelarGastoAprobado(this.m, this.bitacora, sol, this.contexto.sesion().usuarioId);
    if (sol.tipo === 'cierre_ajuste') await aplicarAjusteAprobado(this.m, this.bitacora, sol, this.contexto.sesion().usuarioId);
    await this.cerrar(sol, 'aprobada', null);
    if (sol.tipo === 'suspension') {
      await this.bitacora.registrar({
        entidad: 'solicitud', entidadId: id, privadaId: this.privadaId, accion: 'aprobar', antes: { estado: 'pendiente' },
        despues: { estado: 'aprobada', ...(await this.detalleDeSuspension(sol)) }, motivo: sol.motivo,
        usuarioId: sol.solicitadaPor, autorizoId: this.contexto.sesion().usuarioId,
      });
    }
    if (sol.tipo === 'descuento_libre') {
      // Spec 006 (R-5): el cobro ya se hizo con el descuento; aprobar solo cierra la solicitud y lo deja en la bitácora.
      await this.bitacora.registrar({
        entidad: 'solicitud', entidadId: id, privadaId: this.privadaId, accion: 'aprobar', antes: { estado: 'pendiente' },
        despues: { estado: 'aprobada', ticketId: sol.ticketId, montoCentavos: sol.montoCentavos }, motivo: sol.motivo, usuarioId: sol.solicitadaPor, autorizoId: this.contexto.sesion().usuarioId,
      });
    }
    return this.una(id);
  }

  /** Lo que queda en la bitácora de la aprobación de una suspensión: el TAG o la casa y lo que se devolvió, en la caja y a la tarjeta. */
  private async detalleDeSuspension(sol: Solicitud): Promise<Record<string, unknown>> {
    const r = await this.m.findOneBy(Reembolso, { solicitudId: sol.id });
    const [{ n }]: { n: string }[] = await this.m.query('SELECT coalesce(sum(monto_centavos), 0)::text AS n FROM pagos_en_linea_devoluciones WHERE solicitud_id = $1', [sol.id]);
    return { tagId: sol.tagId, unidadId: sol.unidadId, reembolsoCentavos: r?.montoCentavos ?? 0, ...(Number(n) > 0 ? { devolucionEnLineaCentavos: Number(n) } : {}) };
  }

  /**
   * Spec 025: 409 `PAGO_EN_CURSO` si el TAG o la casa tienen un pago en línea abierto (`creando` o `pendiente`). Al solicitar es un aviso
   * temprano; al aprobar manda: `bloquear` toma antes `candadoPrivada`, el mismo que toma el Pagar para insertar el pago, así que un pago
   * que se está creando se ve (o espera) y uno que se crea después ya encuentra el TAG suspendido (`PagosEnLineaService.crear`).
   */
  private async sinPagoEnCurso(objetivo: ObjetivoReembolso, bloquear = false): Promise<void> {
    if (bloquear) await this.pagos.candadoPrivada(this.m, this.privadaId);
    const abiertos = await this.pagos.abiertosDeObjetivo(this.m, this.privadaId, objetivo);
    if (abiertos.length > 0) throw PAGO_EN_CURSO('unidadId' in objetivo, abiertos.some((a) => a.medio === 'spei'));
  }

  /**
   * Spec 019: aprobar una `suspension` la ejecuta en esta transacción (mismas reglas y candados que el cambio directo de la #71) y, si
   * quien aprueba lo decide, registra el reembolso (P2: se entrega al aprobar). El sugerido se recalcula con el TAG o la casa ya
   * bloqueados: un cobro o una anulación de esos meses espera o ya terminó, así que el tope es el vigente.
   * T-0 019: antes que la privada (orden de candados del pago en línea), los pagos en línea de los tickets `en_linea` del TAG o la casa
   * FOR UPDATE: otra devolución al mismo cargo, una anulación o el barrido sobre él esperan, y el tope por cargo es el vigente.
   */
  private async aprobarSuspension(sol: Solicitud, decision: ReembolsoAprobarDto | undefined): Promise<void> {
    const quien: QuienSuspende = { usuarioId: sol.solicitadaPor, autorizoId: this.contexto.sesion().usuarioId };
    const objetivo: ObjetivoReembolso = sol.tagId ? { tagId: sol.tagId } : { unidadId: sol.unidadId as string };
    const p = await this.prepararSuspension(objetivo, sol.motivo);
    await this.ejecutarSuspension(sol, objetivo, p, decidirReembolso(p.sugerido, decision), quien);
  }

  /**
   * Los candados de suspender un TAG o una casa, en el orden global y el del pago en línea, y lo que se calculó con ellos: los pagos en
   * línea de sus tickets FOR UPDATE, `candadoPrivada`, la privada y el TAG o la casa, y con todo eso el sugerido. Lo comparten aprobar una
   * suspensión y la de un administrador (que lo hace antes de insertar su solicitud). Quien llama ya tomó el candado `cierre:` si hay parte en caja.
   */
  private async prepararSuspension(objetivo: ObjetivoReembolso, motivo: string | undefined): Promise<SuspensionPreparada> {
    const datos = { motivo };
    const enLinea = await this.idsTickets(objetivo, true);
    // `m` y la privada se leen antes: dentro del rol `pasarela` no hay sesión del panel (`sesion()` truena).
    const { m, privadaId } = { m: this.m, privadaId: this.privadaId };
    const bloqueados = enLinea.length > 0 ? await this.contexto.ejecutarAutorSistema(m, this.pasarela(), () => this.pagos.bloquearPagosDeTickets(m, privadaId, enLinea)) : [];
    // Orden de candados del pago en línea: los pagos de los tickets (arriba) y después `candadoPrivada`; luego la privada y el TAG o la casa.
    await this.sinPagoEnCurso(objetivo, true);
    if ('tagId' in objetivo) {
      const b = await bloquearSuspensionTag(this.m, this.privadaId, this.config, objetivo.tagId, 'suspender', datos);
      return { b, sugerido: await this.sugerido(objetivo, b.tag.pagadoHasta, b.h, bloqueados), concepto: `Suspensión del TAG ${b.tag.numero}` };
    }
    const b = await bloquearSuspensionCasa(this.m, this.privadaId, this.config, objetivo.unidadId, 'suspender', datos);
    return { b, sugerido: await this.sugerido(objetivo, b.unidad.pagadoHasta, b.h, bloqueados), concepto: `Suspensión de la casa ${b.unidad.clave}` };
  }

  /** El reembolso ya decidido (la caja primero, luego la tarjeta) y la suspensión, con todo bloqueado: lo escribe igual aprobada o autoaprobada. */
  private async ejecutarSuspension(sol: Solicitud, objetivo: ObjetivoReembolso, p: SuspensionPreparada, r: ReembolsoDecidido | null, quien: QuienSuspende): Promise<void> {
    await this.reembolsar(sol, objetivo, p.sugerido, r, p.concepto, quien);
    if ('tag' in p.b) await suspenderTag(this.m, this.bitacora, this.privadaId, p.b, quien);
    else await aplicarSuspensionCasa(this.m, this.bitacora, this.privadaId, p.b, 'suspender', quien);
  }

  /** El rol `pasarela` de la privada activa: el único que escribe y bloquea en `pagos_en_linea` y sus devoluciones. */
  private pasarela() {
    return { empresaId: this.contexto.sesion().empresaId as string, privadaId: this.privadaId, autor: 'pasarela' as const };
  }

  /**
   * El reembolso ya decidido contra el sugerido partido (`decidirReembolso`, que quien llama corre antes de escribir nada). La parte de caja, si la hay, se registra con su bitácora (409 `DIA_CERRADO`
   * si la caja de hoy ya cerró); la parte en línea (T-0 019) no depende de la caja: una devolución `pendiente` por cargo.
   */
  private async reembolsar(
    sol: Solicitud, objetivo: ObjetivoReembolso, sugerido: SugeridoPartido, r: ReembolsoDecidido | null, concepto: string, quien: QuienSuspende,
  ): Promise<void> {
    if (!r) return;
    if (r.caja) await this.reembolsarEnCaja(sol, objetivo, sugerido, r.caja, concepto, quien);
    if (r.enLineaCentavos > 0) await this.devolverEnLinea(sol, sugerido, r.enLineaCentavos);
  }

  private async reembolsarEnCaja(
    sol: Solicitud, objetivo: ObjetivoReembolso, sugerido: SugeridoPartido, r: { montoCentavos: number; metodo: 'efectivo' | 'transferencia' }, concepto: string, quien: QuienSuspende,
  ): Promise<void> {
    await exigirCajaAbierta(this.m, this.privadaId, 'no se puede registrar el reembolso');
    const s = this.contexto.sesion();
    const id = (await this.m.insert(Reembolso, {
      empresaId: s.empresaId as string, privadaId: this.privadaId, creadoPor: s.usuarioId, solicitudId: sol.id,
      tagId: 'tagId' in objetivo ? objetivo.tagId : null, unidadId: 'unidadId' in objetivo ? objetivo.unidadId : null,
      montoCentavos: r.montoCentavos, sugeridoCentavos: sugerido.cajaCentavos, metodo: r.metodo, ticketIds: sugerido.ticketIdsCaja,
      desdeMes: `${sugerido.desde}-01`, hastaMes: `${sugerido.hasta}-01`, meses: sugerido.meses, solicitadoPor: sol.solicitadaPor, autorizoPor: s.usuarioId,
    })).identifiers[0].id as string;
    await this.registrarEnObjetivo(objetivo, 'reembolsar', {
      reembolsoId: id, solicitudId: sol.id, montoCentavos: r.montoCentavos, metodo: r.metodo, sugeridoCentavos: sugerido.cajaCentavos,
      desde: sugerido.desde, hasta: sugerido.hasta, meses: sugerido.meses, ticketIds: sugerido.ticketIdsCaja, concepto,
    }, sol.motivo, quien);
  }

  /**
   * T-0 019: la parte en línea se reparte entre los cargos (LIFO por mes, `repartirEnLinea`) y cada uno lleva su devolución `pendiente`
   * (rol `pasarela`; los pagos ya están bloqueados) y su bitácora `pago`/`devolver` firmada por quien pidió y quien autorizó. El `/refund`
   * lo hace el barrido, nunca dentro de esta transacción (H6).
   */
  private async devolverEnLinea(sol: Solicitud, sugerido: SugeridoPartido, monto: number): Promise<void> {
    const s = this.contexto.sesion();
    const reparto = repartirEnLinea(sugerido, monto);
    // Como en `aprobarSuspension`: dentro del rol `pasarela` no hay sesión del panel.
    const { m, privadaId } = { m: this.m, privadaId: this.privadaId };
    const ids = await this.contexto.ejecutarAutorSistema(m, this.pasarela(), async () => {
      const hechas: { id: string; forma: string }[] = [];
      for (const d of reparto) {
        const r = await this.pagos.insertarDevolucion(m, {
          empresaId: s.empresaId as string, privadaId, solicitudId: sol.id, pagoId: d.pagoId, ticketId: d.ticketId, montoCentavos: d.montoCentavos,
          sugeridoCentavos: d.sugeridoCentavos, solicitadoPor: sol.solicitadaPor, autorizoPor: s.usuarioId,
        });
        // Spec 025, T-3 (M7): sobre un cargo SPEI la devolución es `manual` (la base la decide por el medio): sin /refund, con su alerta
        // para que la oficina transfiera lo aprobado (sin los $6) y registre la clave de rastreo.
        if (r.forma === 'manual') {
          await this.pagos.alertar(m, {
            empresaId: s.empresaId as string, privadaId, pagoId: d.pagoId, tipo: 'DEVOLUCION_MANUAL', variante: varianteDevolucion(r.id),
            detalle: { devolucionId: r.id, solicitudId: sol.id, ticketId: d.ticketId, motivo: 'SUSPENSION', aDevolverCentavos: d.montoCentavos },
          });
        }
        hechas.push(r);
      }
      return hechas;
    });
    for (const [i, d] of reparto.entries()) {
      await this.bitacora.registrar({
        entidad: 'pago', entidadId: d.pagoId, privadaId: this.privadaId, accion: 'devolver',
        despues: { devolucionId: ids[i].id, forma: ids[i].forma, solicitudId: sol.id, ticketId: d.ticketId, montoCentavos: d.montoCentavos, sugeridoCentavos: d.sugeridoCentavos },
        motivo: sol.motivo, usuarioId: sol.solicitadaPor, autorizoId: s.usuarioId,
      });
    }
  }

  /** H: el periodo en curso de la privada activa. */
  private async periodoHoy(): Promise<Mes> {
    const ce = await contextoEstado(this.m, this.privadaId, this.config);
    return periodoDe(ce.hoy, ce.diaInicio);
  }

  async rechazar(id: string, dto: RechazarDto): Promise<SolicitudDto> {
    if (!lleno(dto.motivo)) throw MOTIVO_REQUERIDO('Rechazar una solicitud necesita un motivo.');
    const sol = await this.paraResolver(id, dto.credenciales);
    await this.cerrar(sol, 'rechazada', dto.motivo.trim());
    const quien = { usuarioId: sol.solicitadaPor, autorizoId: this.contexto.sesion().usuarioId };
    await this.bitacora.registrar({ entidad: 'solicitud', entidadId: id, privadaId: this.privadaId, accion: 'rechazar', antes: { estado: 'pendiente' }, despues: { estado: 'rechazada' }, motivo: dto.motivo.trim(), ...quien });
    // Spec 019 (review PR #72, N3): el rechazo de una suspensión también queda en el TAG o la casa (y en el historial de cada titular).
    if (sol.tipo === 'suspension') {
      const objetivo: ObjetivoReembolso = sol.tagId ? { tagId: sol.tagId } : { unidadId: sol.unidadId as string };
      await this.registrarEnObjetivo(objetivo, 'rechazar_suspension', { solicitudId: id }, dto.motivo.trim(), quien);
    }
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

  /** Aprobar una anulación pendiente: los candados (`bloquearAnulacion`) y el efecto (`aplicarAnulacion`). */
  private async anular(sol: Solicitud, corregida: DevolucionDto | undefined): Promise<void> {
    const bloqueo = await this.bloquearAnulacion(sol.ticketId as string, (estado) => new ErrorApi(409, 'TICKET_NO_VIGENTE', 'El ticket ya no está vigente.', { detalles: { estado } }));
    // Spec 043: vale lo que decide quien aprueba; si no corrige nada, lo que se pidió.
    const pedida = sol.devolucionCentavos === null ? undefined : { montoCentavos: sol.devolucionCentavos, ...(sol.devolucionMetodo ? { metodo: sol.devolucionMetodo } : {}) };
    const decidida = this.devolucionDe(bloqueo.ticket, corregida ?? pedida);
    await this.aplicarAnulacion(sol, bloqueo, await this.calcularRegresos(bloqueo.ticket), decidida);
  }

  /**
   * Los candados de anular un ticket, en el orden global, y lo que se leyó con ellos puestos. Lo comparten aprobar una anulación y la
   * anulación de un administrador (que los toma antes de insertar su solicitud). `noVigente` arma el error si el ticket ya no está vigente
   * (409 al aprobar, 422 `TICKET_NO_ANULABLE` al solicitar).
   */
  private async bloquearAnulacion(ticketId: string, noVigente: (estado: string) => ErrorApi): Promise<BloqueoAnulacion> {
    const s = this.contexto.sesion();
    // Spec 020 F2, T-4 (Q4): el pago en línea del ticket (si lo tiene), FOR UPDATE antes que la privada (orden de candados del pago en
    // línea): una confirmación o un reembolso del barrido en curso terminan primero. Con el rol `pasarela`, el único que lo escribe.
    const pasarela = { empresaId: s.empresaId as string, privadaId: this.privadaId, autor: 'pasarela' as const };
    const pago = await this.contexto.ejecutarAutorSistema(this.m, pasarela, () => this.pagos.paraAnular(this.m, ticketId));
    // Spec 008 (F-3): la privada FOR SHARE primero; la modalidad no cambia hasta que termine la anulación.
    await modalidadBloqueada(this.m, this.privadaId);
    const ticket = await this.m.createQueryBuilder(Ticket, 't').setLock('pessimistic_write').where('t.id = :id', { id: ticketId }).getOneOrFail();
    if (ticket.estado !== 'vigente') throw noVigente(ticket.estado);
    await this.sinReembolso(ticket);
    const renglones = await this.m.find(TicketRenglon, { where: { ticketId: ticket.id } });
    const creados = await this.m.find(Tag, { where: { creadoPorTicketId: ticket.id } });
    // Spec 008 (R-6, R-7): en una privada por casa, la casa del ticket (la de su cuota, o la del titular) se bloquea FOR NO KEY UPDATE con sus
    // TAGs cubiertos antes que los demás TAGs, y al final se vuelve a espejar: lo que regrese un TAG cubierto no deja la casa dispareja.
    const cuota = renglones.find((r) => r.tipo === 'cuota_unidad' && r.unidadId);
    const casaId = cuota?.unidadId ?? (await this.casaDelTitular(ticket.titularId));
    if (casaId) await bloquearCasa(this.m, this.privadaId, casaId, 'escribir');
    const idsTags = [...new Set([...renglones.map((r) => r.tagId), ...creados.map((t) => t.id), ...creados.map((t) => t.reponeATagId)].filter((x): x is string => !!x))];
    if (idsTags.length) await this.m.createQueryBuilder(Tag, 't').setLock('pessimistic_write').where('t.id IN (:...ids)', { ids: idsTags }).orderBy('t.id').getMany();
    // Spec 019 (review PR #72, B1): con la casa y los TAGs ya bloqueados; un reembolso que se confirmó mientras esperábamos ya se ve aquí.
    await this.sinReembolso(ticket);
    return { ticket, cuota, casaId, pago, pasarela };
  }

  /** El efecto de anular, con los candados ya tomados (`bloquearAnulacion`) y los `regresos` calculados con ellos. */
  private async aplicarAnulacion(sol: Solicitud, { ticket, cuota, casaId, pago, pasarela }: BloqueoAnulacion, { regresos, regresoCasa }: RegresosAnulacionDto, devolucion: Devolucion | null): Promise<void> {
    const s = this.contexto.sesion();
    const mes = (x: string | null): string | null => (x ? normalizarMes(x) : null);
    const motivoTag = `Se anuló el ticket ${ticket.folio}`;
    const quien = { usuarioId: sol.solicitadaPor, autorizoId: s.usuarioId };
    const ahora = () => ({ actualizadoEn: new Date(), actualizadoPor: s.usuarioId });
    for (const r of regresos) {
      const antes = await this.m.findOneByOrFail(Tag, { id: r.tagId });
      if (r.efecto === 'se_cancela') {
        // El TAG nuevo o el de la reposición que dio de alta este ticket (REQ-29); la fecha de baja la pone la base. Si era una
        // reposición, se deshace: el TAG ya no "reemplaza a" nadie (el anterior vuelve a su estado) y el vínculo queda en la bitácora.
        const repuesto = antes.reponeATagId ? await this.m.findOneBy(Tag, { id: antes.reponeATagId }) : null;
        await this.m.update(Tag, { id: r.tagId }, { estadoAdmin: 'cancelado', motivoEstado: 'anulación', reponeATagId: null, ...ahora() });
        await this.bitacora.registrar({
          entidad: 'tag', entidadId: r.tagId, privadaId: this.privadaId, accion: 'cancelar',
          antes: { estadoAdmin: antes.estadoAdmin, ...(repuesto ? { reponeA: repuesto.numero } : {}) }, despues: { estadoAdmin: 'cancelado', ticketId: ticket.id, folio: ticket.folio }, motivo: motivoTag, ...quien, // `ticketId`: lo lee `tagsReutilizables`
        });
        continue;
      }
      const cambios: Partial<Tag> = { pagadoHasta: primerDia(r.pagadoHasta), ...(r.suspendidoDesde ? { suspendidoDesde: primerDia(r.suspendidoDesde) } : {}), ...ahora() };
      // Solo vuelve a `cancelado` el que estaba sacado al reponerse (D-6): conserva de motivo `sacado`, como los migrados.
      if (r.efecto === 'vuelve_a_estado') Object.assign(cambios, { estadoAdmin: r.estadoAdminNuevo as string, motivoEstado: r.estadoAdminNuevo === 'cancelado' ? 'sacado' : null });
      await this.m.update(Tag, { id: r.tagId }, cambios as object);
      if (r.suspendidoDesde) {
        // Spec 036: el TAG que el ticket reactivó vuelve a quedar suspendido (S0) con su pagado hasta de antes.
        await this.bitacora.registrar({
          entidad: 'tag', entidadId: r.tagId, privadaId: this.privadaId, accion: 'suspender',
          antes: { suspendidoDesde: mes(antes.suspendidoDesde), pagadoHasta: mes(antes.pagadoHasta) }, despues: { suspendidoDesde: r.suspendidoDesde, pagadoHasta: r.pagadoHasta }, motivo: motivoTag, ...quien,
        });
      } else if (mes(antes.pagadoHasta) !== r.pagadoHasta) {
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
    if (cuota && regresoCasa) {
      const antesCasa = await this.m.findOneByOrFail(Unidad, { id: regresoCasa.unidadId });
      await this.m.update(Unidad, { id: regresoCasa.unidadId }, {
        pagadoHasta: primerDia(regresoCasa.pagadoHasta), ...(regresoCasa.suspendidoDesde ? { suspendidaDesde: primerDia(regresoCasa.suspendidoDesde) } : {}), ...ahora(),
      });
      if (regresoCasa.suspendidoDesde) {
        await this.bitacora.registrar({
          entidad: 'unidad', entidadId: regresoCasa.unidadId, privadaId: this.privadaId, accion: 'suspender',
          antes: { suspendidaDesde: mes(antesCasa.suspendidaDesde), pagadoHasta: mes(antesCasa.pagadoHasta) }, despues: { suspendidaDesde: regresoCasa.suspendidoDesde, pagadoHasta: regresoCasa.pagadoHasta }, motivo: motivoTag, ...quien,
        });
      } else if (mes(antesCasa.pagadoHasta) !== regresoCasa.pagadoHasta) {
        await this.bitacora.registrar({
          entidad: 'unidad', entidadId: regresoCasa.unidadId, privadaId: this.privadaId, accion: 'regresar_pagado_hasta',
          antes: { pagadoHasta: mes(antesCasa.pagadoHasta) }, despues: { pagadoHasta: regresoCasa.pagadoHasta }, motivo: sol.motivo, ...quien,
        });
      }
    }
    if (casaId) await espejarCasa(this.m, this.privadaId, [casaId], s.usuarioId);
    await this.m.update(Ticket, { id: ticket.id }, { estado: 'anulado', conservaCobro: devolucion !== null, anuladoEn: () => 'now()', anuladoPor: sol.solicitadaPor, anuladoMotivo: sol.motivo, anuladoAutorizoPor: s.usuarioId, actualizadoEn: new Date(), actualizadoPor: s.usuarioId });
    const factura = await anularFactura(this.m, ticket, s.usuarioId); // spec 044
    await this.bitacora.registrar({
      entidad: 'ticket', entidadId: ticket.id, privadaId: this.privadaId, accion: 'anular', antes: { estado: 'vigente', folio: ticket.folio }, despues: { estado: 'anulado', folio: ticket.folio, ...(devolucion ? { devolucion } : {}), ...(factura ? { factura } : {}) },
      motivo: sol.motivo, usuarioId: sol.solicitadaPor, autorizoId: s.usuarioId,
    });
    if (devolucion?.metodo) {
      await exigirCajaAbierta(this.m, this.privadaId, 'no se puede registrar la devolución');
      await this.m.insert(DevolucionTicket, {
        empresaId: ticket.empresaId, privadaId: this.privadaId, creadoPor: s.usuarioId, ticketId: ticket.id, tipo: 'anulacion', solicitudId: sol.id,
        montoCentavos: devolucion.montoCentavos, metodo: devolucion.metodo, solicitadoPor: sol.solicitadaPor, autorizoPor: s.usuarioId,
      });
    }
    if (pago?.estado === 'aplicado') await this.reembolsarPagoEnLinea(sol, ticket, pago, pasarela);
  }

  /**
   * Spec 020 F2, T-4 (Q4): anular el ticket de un pago en línea devuelve el dinero a la tarjeta. El pago pasa a `por_reembolsar`
   * (`aplicado --no_aplica-->`, motivo `TICKET_ANULADO`) en esta misma transacción, con su alerta; el `/refund` lo hace el barrido (cada
   * 15 min, pasada la espera de 2 min) con su GET previo, así que nunca se duplica ni queda una transacción abierta durante el HTTP (H6).
   * La bitácora del pago la firman quien solicitó y quien autorizó.
   */
  private async reembolsarPagoEnLinea(
    sol: Solicitud, ticket: Ticket, pago: { id: string; medio: MedioPago; totalCentavos: number; cargoServicioCentavos: number; cargoId: string | null },
    pasarela: { empresaId: string; privadaId: string; autor: 'pasarela' },
  ): Promise<void> {
    await this.contexto.ejecutarAutorSistema(this.m, pasarela, async () => {
      const p = await this.pagos.pasar(this.m, pago.id, 'no_aplica', { motivo: 'TICKET_ANULADO' });
      await this.pagos.alertar(this.m, {
        empresaId: pasarela.empresaId, privadaId: pasarela.privadaId, pagoId: pago.id, tipo: 'TICKET_ANULADO',
        detalle: { ticketId: ticket.id, folio: Number(ticket.folio), solicitudId: sol.id, totalCentavos: pago.totalCentavos },
      });
      // Spec 025, T-3 (ADR 0008 §6): un SPEI no vuelve por Openpay; se devuelve a mano el total más los $6 (la causa no es del residente).
      if (pago.medio === 'spei') {
        await this.pagos.alertar(this.m, {
          empresaId: pasarela.empresaId, privadaId: pasarela.privadaId, pagoId: pago.id, tipo: 'DEVOLUCION_MANUAL',
          detalle: {
            cargoId: pago.cargoId, motivo: 'TICKET_ANULADO', ticketId: ticket.id, folio: Number(ticket.folio), totalCentavos: pago.totalCentavos, importeCentavos: importeDelPago(pago),
            recibidoCentavos: p.recibidoCentavos ?? null,
            aDevolverCentavos: aDevolverSpei({ ...pago, estado: 'por_reembolsar', motivo: 'TICKET_ANULADO', recibidoCentavos: p.recibidoCentavos ?? null }),
          },
        });
      }
    });
    await this.bitacora.registrar({
      entidad: 'pago', entidadId: pago.id, privadaId: this.privadaId, accion: 'no_aplica', antes: { estado: 'aplicado' },
      despues: { estado: 'por_reembolsar', motivo: 'TICKET_ANULADO', ticketId: ticket.id, folio: Number(ticket.folio), totalCentavos: pago.totalCentavos, cargoId: pago.cargoId },
      motivo: sol.motivo, usuarioId: sol.solicitadaPor, autorizoId: this.contexto.sesion().usuarioId,
    });
  }
}

/** Lo que `prepararSuspension` bloqueó y calculó: el TAG o la casa, el sugerido de ese momento y el concepto del reembolso. */
interface SuspensionPreparada {
  b: SuspensionTagBloqueada | SuspensionCasaBloqueada;
  sugerido: SugeridoPartido;
  concepto: string;
}

/** Lo que `bloquearAnulacion` dejó bloqueado y leído: el ticket, la cuota de casa (si la cobró), la casa, el pago en línea y el contexto `pasarela`. */
interface BloqueoAnulacion {
  ticket: Ticket;
  cuota: TicketRenglon | undefined;
  casaId: string | null;
  pago: Awaited<ReturnType<PagosDb['paraAnular']>>;
  pasarela: { empresaId: string; privadaId: string; autor: 'pasarela' };
}

/** El sugerido del núcleo en la forma del contrato (sin los topes por cargo ni los tickets de caja, que son internos). */
function sugeridoDto(x: SugeridoPartido): SugeridoReembolsoDto {
  return {
    desde: x.desde, hasta: x.hasta, meses: x.meses, mesesSinTicket: x.mesesSinTicket, centavos: x.centavos, cajaCentavos: x.cajaCentavos, enLineaCentavos: x.enLineaCentavos,
    desglose: x.desglose.map((d) => ({ ...d })),
  };
}
