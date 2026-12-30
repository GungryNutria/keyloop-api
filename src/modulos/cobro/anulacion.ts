import { Injectable } from '@nestjs/common';
import { In } from 'typeorm';
import { ErrorApi } from '../../comun/error-api';
import { cubiertoPorCasa } from '../../core/casa';
import { normalizarMes } from '../../core/meses';
import { importeDelPago, aDevolverSpei, type MedioPago } from '../../core/pago-en-linea';
import { type Devolucion, PLAZO_ANULACION_HORAS } from '../../core/saldo-anulacion';
import type { EstadoAdmin, TipoTitular } from '../../core/tipos';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { DevolucionTicket, Tag, Ticket, TicketRenglon, Titular, Unidad } from '../../db/entidades';
import { PagosDb } from '../../db/pagos';
import { BitacoraService } from '../bitacora/bitacora.service';
import { exigirEfectivoEnCaja } from '../cierres/efectivo';
import { exigirCajaAbierta } from '../gastos/cierre-del-dia';
import type { RegresoCasaDto, RegresoDto, RegresosAnulacionDto } from '../solicitudes/solicitudes.dto';
import { bloquearCasa, espejarCasa, modalidadBloqueada, modalidadCobro, tagsCubiertos } from '../unidades/casa';
import { plazoParaAnular } from './anulado';
import { anularFactura } from './factura-ticket';

const LINEAS_DE_TAG = ['mensual', 'anual', 'ciclo'];
const primerDia = (m: string | null): string | null => (m ? `${m}-01` : null);

/** Lo que `bloquear` dejó bloqueado y leído: el ticket, la cuota de casa (si la cobró), la casa, el pago en línea y el contexto `pasarela`. */
export interface BloqueoAnulacion {
  ticket: Ticket;
  cuota: TicketRenglon | undefined;
  casaId: string | null;
  pago: Awaited<ReturnType<PagosDb['paraAnular']>>;
  pasarela: { empresaId: string; privadaId: string; autor: 'pasarela' };
}

/**
 * Quién anula y cómo (spec 052). Con solicitud (spec 043): `solicitudId` y quien la autorizó. Sin autorización («Anular y cobrar de nuevo»):
 * `solicitudId` y `autorizoPor` nulos, sin devolución y conservando el cobro también en línea (no se devuelve por Openpay).
 */
export interface AnulacionDecidida {
  motivo: string;
  solicitadaPor: string;
  autorizoPor: string | null;
  solicitudId: string | null;
  devolucion: Devolucion | null;
  conservaCobro: boolean;
  sinAutorizacion: boolean;
}

/**
 * Anular un ticket (specs 008, 019, 036, 038, 041, 043): los candados, lo que regresa a cada TAG y a la casa, y el efecto. Lo comparten la
 * solicitud de anulación (aprobada o del administrador, `SolicitudesService`) y «Anular y cobrar de nuevo» (spec 052, `CobroService`).
 */
@Injectable()
export class AnulacionTickets {
  constructor(
    private readonly contexto: ContextoSolicitud,
    private readonly bitacora: BitacoraService,
    private readonly pagos: PagosDb,
  ) {}

  private get m() {
    return this.contexto.manager();
  }
  private get privadaId(): string {
    return this.contexto.sesion().privadaActivaId as string;
  }

  /**
   * Spec 052: corre `fn` sobre lo que haría una anulación sin dejarla escrita: SAVEPOINT, `fn` (que anula y calcula) y ROLLBACK TO SAVEPOINT, también
   * si falla. Lo usan la vista previa, la propuesta y la disponibilidad de «Anular y cobrar de nuevo». Va en la transacción de la petición
   * (`TransaccionInterceptor`, lectura y escritura también en GET): los bloqueos tomados dentro se sueltan al regresar al SAVEPOINT, y lo que `fn`
   * devuelve ya son datos leídos. No sirve en una ruta `@SinTransaccion()`.
   */
  async simular<T>(fn: () => Promise<T>): Promise<T> {
    await this.m.query('SAVEPOINT anular_y_cobrar');
    try {
      return await fn();
    } finally {
      await this.m.query('ROLLBACK TO SAVEPOINT anular_y_cobrar');
      await this.m.query('RELEASE SAVEPOINT anular_y_cobrar');
    }
  }

  /**
   * Spec 043: 48 horas desde que se emitió para pedir la anulación, en todos los roles; aprobarla no vence. Un pago en línea no tiene plazo,
   * salvo al anularlo sin autorización (spec 052, `tambienEnLinea`): ahí la diferencia sale de la caja.
   */
  async exigirPlazo(ticket: Ticket, tambienEnLinea = false): Promise<void> {
    const plazo = await plazoParaAnular(this.m, ticket, tambienEnLinea);
    if (plazo.vencido) {
      throw new ErrorApi(422, 'ANULACION_FUERA_DE_PLAZO', `Ya no se puede anular el ticket ${ticket.folio}: pasaron más de ${PLAZO_ANULACION_HORAS} horas desde que se emitió.`, {
        detalles: { folio: ticket.folio, hasta: (plazo.hasta as Date).toISOString() },
      });
    }
  }

  /**
   * Spec 019: un ticket del que salió un reembolso no se anula (409 `TICKET_CON_REEMBOLSO`): esos meses ya se devolvieron. Se llama al
   * solicitar la anulación (aviso temprano) y dos veces al aprobarla: antes de los candados (falla rápido) y de nuevo DESPUÉS de bloquear
   * la casa y los TAGs del ticket. Un reembolso en curso tiene bloqueado su TAG (o su casa) desde antes de leer los tickets hasta su
   * commit; la anulación espera en ese candado y, en READ COMMITTED, la segunda lectura ya ve el reembolso confirmado. El candado del
   * ticket no basta: el reembolso no lo toma.
   */
  async sinReembolso(ticket: Ticket): Promise<void> {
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

  /**
   * Qué le pasa a cada TAG al anular el ticket (REQ-29, REQ-72): el pagado hasta que regresa, los TAGs que el ticket dio de alta se
   * cancelan y el TAG repuesto vuelve a su estado. 409 si otro ticket vigente paga meses posteriores de esos TAGs o repone un
   * TAG que este ticket creó. Ordenado por número de TAG.
   */
  async calcularRegresos(ticket: Ticket): Promise<RegresosAnulacionDto> {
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
      if (posterior) this.posteriorPrimero(posterior);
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
      if (posterior) this.posteriorPrimero(posterior);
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
  async casaDelTitular(titularId: string): Promise<string | null> {
    if ((await modalidadCobro(this.m, this.privadaId)) !== 'por_unidad') return null;
    const t = await this.m.findOneBy(Titular, { id: titularId });
    return t && t.tipo === 'residente' && t.estado === 'activo' ? t.unidadId : null;
  }

  private posteriorPrimero(posterior: { folio: string; tag_id: string }): never {
    throw new ErrorApi(409, 'ANULAR_POSTERIOR_PRIMERO', `Primero hay que anular el ticket ${posterior.folio}, que paga meses posteriores del mismo TAG.`, {
      detalles: { folioPosterior: Number(posterior.folio), tagId: posterior.tag_id },
    });
  }

  /**
   * Los candados de anular un ticket, en el orden global, y lo que se leyó con ellos puestos. Lo comparten aprobar una anulación, la
   * anulación de un administrador (que los toma antes de insertar su solicitud) y «Anular y cobrar de nuevo» (spec 052). `noVigente` arma el
   * error si el ticket ya no está vigente (409 al aprobar, 422 `TICKET_NO_ANULABLE` al solicitar, 409 `TICKET_YA_SUSTITUIDO` al cobrar).
   *
   * Con `cobro` (spec 052) se toman también, en el mismo orden, los del cobro que lo sustituye: `cierre:` (quien llama, antes) → pago en
   * línea del ticket → privada FOR SHARE → ticket FOR UPDATE → titular FOR SHARE → casa(s) por id → TODOS los TAGs (los del ticket, los del
   * titular y los del borrador) en una sola sentencia ORDER BY id; el inventario lo toma después el cobro. Así el cobro no toma ninguna fila
   * nueva antes del inventario: lo que vuelve a bloquear ya es suyo.
   */
  async bloquear(ticketId: string, noVigente: (t: Ticket) => Error | Promise<Error>, cobro?: { tagIds: readonly string[] }): Promise<BloqueoAnulacion> {
    const s = this.contexto.sesion();
    // Spec 020 F2, T-4 (Q4): el pago en línea del ticket (si lo tiene), FOR UPDATE antes que la privada (orden de candados del pago en
    // línea): una confirmación o un reembolso del barrido en curso terminan primero. Con el rol `pasarela`, el único que lo escribe.
    const pasarela = { empresaId: s.empresaId as string, privadaId: this.privadaId, autor: 'pasarela' as const };
    const pago = await this.contexto.ejecutarAutorSistema(this.m, pasarela, () => this.pagos.paraAnular(this.m, ticketId));
    // Spec 008 (F-3): la privada FOR SHARE primero; la modalidad no cambia hasta que termine la anulación.
    await modalidadBloqueada(this.m, this.privadaId);
    const ticket = await this.m.createQueryBuilder(Ticket, 't').setLock('pessimistic_write').where('t.id = :id', { id: ticketId }).getOneOrFail();
    if (ticket.estado !== 'vigente') throw await noVigente(ticket);
    await this.sinReembolso(ticket);
    // Spec 052: el titular FOR SHARE entre el ticket y la casa, como en el cobro (su tipo decide `sin_cobro`; la conversión lo toma FOR UPDATE).
    if (cobro) await this.m.query('SELECT id FROM titulares WHERE id = $1 AND privada_id = $2 FOR SHARE', [ticket.titularId, this.privadaId]);
    const renglones = await this.m.find(TicketRenglon, { where: { ticketId: ticket.id } });
    const creados = await this.m.find(Tag, { where: { creadoPorTicketId: ticket.id } });
    // Spec 008 (R-6, R-7): en una privada por casa, la casa del ticket (la de su cuota, o la del titular) se bloquea FOR NO KEY UPDATE con sus
    // TAGs cubiertos antes que los demás TAGs, y al final se vuelve a espejar: lo que regrese un TAG cubierto no deja la casa dispareja.
    const cuota = renglones.find((r) => r.tipo === 'cuota_unidad' && r.unidadId);
    const delTitular = cobro || !cuota?.unidadId ? await this.casaDelTitular(ticket.titularId) : null;
    const casaId = cuota?.unidadId ?? delTitular;
    // Spec 052: el cobro usa la casa de hoy del titular; si la cuota anulada es de otra, las dos, por id.
    const casas = [...new Set([casaId, ...(cobro ? [delTitular] : [])].filter((x): x is string => !!x))].sort();
    for (const c of casas) await bloquearCasa(this.m, this.privadaId, c, 'escribir');
    const idsTags = [...new Set([...renglones.map((r) => r.tagId), ...creados.map((t) => t.id), ...creados.map((t) => t.reponeATagId), ...(cobro?.tagIds ?? [])].filter((x): x is string => !!x))];
    if (cobro) {
      await this.m.createQueryBuilder(Tag, 't').setLock('pessimistic_write')
        .where('(t.titularId = :titular OR t.id IN (:...ids)) AND t.privadaId = :p', { titular: ticket.titularId, ids: idsTags.length ? idsTags : ['00000000-0000-0000-0000-000000000000'], p: this.privadaId })
        .orderBy('t.id').getMany();
    } else if (idsTags.length) {
      await this.m.createQueryBuilder(Tag, 't').setLock('pessimistic_write').where('t.id IN (:...ids)', { ids: idsTags }).orderBy('t.id').getMany();
    }
    // Spec 019 (review PR #72, B1): con la casa y los TAGs ya bloqueados; un reembolso que se confirmó mientras esperábamos ya se ve aquí.
    await this.sinReembolso(ticket);
    return { ticket, cuota, casaId, pago, pasarela };
  }

  /** El efecto de anular, con los candados ya tomados (`bloquear`) y los `regresos` calculados con ellos. */
  async aplicar({ ticket, cuota, casaId, pago, pasarela }: BloqueoAnulacion, { regresos, regresoCasa }: RegresosAnulacionDto, sol: AnulacionDecidida): Promise<void> {
    const s = this.contexto.sesion();
    const devolucion = sol.devolucion;
    const mes = (x: string | null): string | null => (x ? normalizarMes(x) : null);
    const motivoTag = `Se anuló el ticket ${ticket.folio}`;
    const quien = { usuarioId: sol.solicitadaPor, autorizoId: sol.autorizoPor };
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
    await this.m.update(Ticket, { id: ticket.id }, {
      estado: 'anulado', conservaCobro: sol.conservaCobro, anulacionSinAutorizacion: sol.sinAutorizacion, anuladoEn: () => 'now()', anuladoPor: sol.solicitadaPor, anuladoMotivo: sol.motivo,
      anuladoAutorizoPor: sol.autorizoPor, actualizadoEn: new Date(), actualizadoPor: s.usuarioId,
    });
    const factura = await anularFactura(this.m, ticket, s.usuarioId); // spec 044
    await this.bitacora.registrar({
      entidad: 'ticket', entidadId: ticket.id, privadaId: this.privadaId, accion: 'anular', antes: { estado: 'vigente', folio: ticket.folio }, despues: { estado: 'anulado', folio: ticket.folio, ...(devolucion ? { devolucion } : {}), ...(factura ? { factura } : {}), ...(sol.sinAutorizacion ? { sinAutorizacion: true } : {}) },
      motivo: sol.motivo, ...quien,
    });
    if (devolucion?.metodo) {
      await exigirCajaAbierta(this.m, this.privadaId, 'no se puede registrar la devolución');
      if (devolucion.metodo === 'efectivo') await exigirEfectivoEnCaja(this.m, this.privadaId, { montoCentavos: devolucion.montoCentavos, rol: s.rol, tipo: 'devolucion' });
      await this.m.insert(DevolucionTicket, {
        empresaId: ticket.empresaId, privadaId: this.privadaId, creadoPor: s.usuarioId, ticketId: ticket.id, tipo: 'anulacion', solicitudId: sol.solicitudId,
        montoCentavos: devolucion.montoCentavos, metodo: devolucion.metodo, solicitadoPor: sol.solicitadaPor, autorizoPor: sol.autorizoPor as string,
      });
    }
    // Spec 052: sin autorización el cobro en línea se conserva (la diferencia sale de la caja): el pago no vuelve por Openpay y se queda `aplicado`.
    if (pago?.estado === 'aplicado' && !sol.sinAutorizacion) await this.reembolsarPagoEnLinea(sol, ticket, pago, pasarela);
  }

  /**
   * Spec 020 F2, T-4 (Q4): anular el ticket de un pago en línea devuelve el dinero a la tarjeta. El pago pasa a `por_reembolsar`
   * (`aplicado --no_aplica-->`, motivo `TICKET_ANULADO`) en esta misma transacción, con su alerta; el `/refund` lo hace el barrido (cada
   * 15 min, pasada la espera de 2 min) con su GET previo, así que nunca se duplica ni queda una transacción abierta durante el HTTP (H6).
   * La bitácora del pago la firman quien solicitó y quien autorizó.
   */
  private async reembolsarPagoEnLinea(
    sol: AnulacionDecidida, ticket: Ticket, pago: { id: string; medio: MedioPago; totalCentavos: number; cargoServicioCentavos: number; cargoId: string | null },
    pasarela: { empresaId: string; privadaId: string; autor: 'pasarela' },
  ): Promise<void> {
    await this.contexto.ejecutarAutorSistema(this.m, pasarela, async () => {
      const p = await this.pagos.pasar(this.m, pago.id, 'no_aplica', { motivo: 'TICKET_ANULADO' });
      await this.pagos.alertar(this.m, {
        empresaId: pasarela.empresaId, privadaId: pasarela.privadaId, pagoId: pago.id, tipo: 'TICKET_ANULADO',
        detalle: { ticketId: ticket.id, folio: Number(ticket.folio), solicitudId: sol.solicitudId, totalCentavos: pago.totalCentavos },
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
      motivo: sol.motivo, usuarioId: sol.solicitadaPor, autorizoId: sol.autorizoPor,
    });
  }
}
