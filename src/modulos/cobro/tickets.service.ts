import { Inject, Injectable } from '@nestjs/common';
import { Brackets, In } from 'typeorm';
import type { Config } from '../../comun/config';
import { ErrorApi } from '../../comun/error-api';
import { hoyEnZona } from '../../comun/hoy';
import { leyendaEntrega } from '../../core/entrega';
import { estadoCobranza, suspension } from '../../core/estado-cobranza';
import { normalizarMes } from '../../core/meses';
import { adeudoAlSuspender } from '../../core/suspendido';
import { puede } from '../../core/matriz';
import { mesesDeRegalo, piezasDeRegalo } from '../../core/promos';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { CONFIG } from '../../db/db.module';
import { Privada, Solicitud, SolicitudFactura, Tag, Ticket, TicketRenglon, Titular, Unidad, Usuario } from '../../db/entidades';
import { calendarioDe } from '../calendario/calendario';
import { CUENTA, ENTRO, entroDe } from '../cierres/dinero-ticket';
import { fiscalesGuardados, mismosFiscales, versionVigente, vistaVersion } from '../titulares/fiscales';
import { vistaTagsCubiertos } from '../unidades/casa';
import { type DevolucionHecha, devolucionesDe, type Plazo, plazoParaAnular, plazoParaSustituir, saldoDe } from './anulado';
import { tagsReutilizables } from './tags-reutilizables';
import type { ConsultaTicketsDto, ReanudaDto, PaginaTicketsDto, RenglonVistaDto, TagCreadoDto, TagResultadoDto, TicketDetalleDto, TicketCreadoDto, TicketLigadoDto, PlazoDto, AnulacionPendienteDto, DevolucionTicketDto, FacturaTicketDto } from './cobro.dto';

const NO_ENCONTRADO = () => new ErrorApi(404, 'NO_ENCONTRADO', 'No se encontró lo que buscas.');
const ORDEN_EXTRA = ['nuevo_tag', 'reposicion', 'porta_tag'];
/** Lo que la lista muestra en la columna del cajero de un ticket cobrado en línea (spec 020 F2). */
export const CAJERO_EN_LINEA = 'En línea';
const devolucionDto = (d: DevolucionHecha | undefined): DevolucionTicketDto | null => (d ? { montoCentavos: d.montoCentavos, metodo: d.metodo, en: d.en.toISOString() } : null);
const plazoDto = (p: Plazo): PlazoDto => ({ hasta: p.hasta?.toISOString() ?? null, vencido: p.vencido });

/** Quién cobró: un usuario del panel (`cajero_id`) o el sistema (`autor_sistema`, la pasarela de pago en línea; spec 020 F2). */
export const autorTicket = (t: Pick<Ticket, 'autorSistema'>): 'usuario' | 'sistema' => (t.autorSistema ? 'sistema' : 'usuario');

/** Lectura de tickets guardados: detalle, lista y el armado de la respuesta de `POST /tickets`. */
@Injectable()
export class TicketsService {
  constructor(
    private readonly contexto: ContextoSolicitud,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  private get m() {
    return this.contexto.manager();
  }

  /**
   * Un cajero abre sus propios tickets y, de otro cajero, solo el anulado que todavía se puede cobrar de nuevo (spec 043: el cliente puede volver en
   * otro turno): en plazo y sin sustituto. Supervisor y administrador, los de la privada. Sin sesión (contexto de sistema) no se limita.
   */
  private async puedeVer(t: Ticket): Promise<boolean> {
    const s = this.contexto.sesionOpcional();
    if (s?.rol !== 'cajero' || t.cajeroId === s.usuarioId) return true;
    if (t.estado !== 'anulado' || (await plazoParaSustituir(this.m, t)).vencido) return false;
    return !(await this.m.existsBy(Ticket, { sustituyeTicketId: t.id, privadaId: t.privadaId }));
  }

  /** Spec 040: el otro ticket de una sustitución, como lo ve quien consulta (folio y estado siempre; abrirlo, según `puedeVer`). */
  async ligado(t: Ticket): Promise<TicketLigadoDto> {
    return { id: t.id, folio: t.folio as number, estado: t.estado, puedeVerlo: await this.puedeVer(t) };
  }

  async detalle(id: string): Promise<TicketDetalleDto> {
    const t = await this.m.findOneBy(Ticket, { id, privadaId: this.contexto.privadaActiva() });
    if (!t) throw NO_ENCONTRADO();
    // En el contexto de sistema (spec 020)
    // no hay sesión: el residente ya verificó con su RLS que el ticket es suyo.
    if (!(await this.puedeVer(t))) throw NO_ENCONTRADO();
    // Spec 020 F2: un ticket cobrado en línea no tiene cajero (`autor_sistema = 'pasarela'`).
    const [titular, cajero, renglones] = await Promise.all([
      this.m.findOneByOrFail(Titular, { id: t.titularId }),
      t.cajeroId ? this.m.findOneByOrFail(Usuario, { id: t.cajeroId }) : null,
      this.m.find(TicketRenglon, { where: { ticketId: id } }),
    ]);
    const idsAnulacion = [t.anuladoPor, t.anuladoAutorizoPor].filter((x): x is string => !!x);
    const anuladores = idsAnulacion.length ? await this.m.find(Usuario, { where: { id: In(idsAnulacion) } }) : [];
    const persona = (uid: string | null) => (uid ? { id: uid, nombre: anuladores.find((u) => u.id === uid)?.nombre ?? '' } : null);
    const tagIds = [...new Set(renglones.map((r) => r.tagId).filter((x): x is string => !!x))];
    const tags = tagIds.length ? await this.m.find(Tag, { where: { id: In(tagIds) } }) : [];
    const numero = (tagId: string | null) => tags.find((x) => x.id === tagId)?.numero ?? null;
    // Spec 008: la cuota de la casa (a lo más una por ticket).
    const cuota = renglones.find((r) => r.tipo === 'cuota_unidad' && r.unidadId);
    const casa = cuota ? await this.m.findOneByOrFail(Unidad, { id: cuota.unidadId as string }) : null;

    const lineas = [...renglones].sort((a, b) => {
      const ea = ORDEN_EXTRA.indexOf(a.tipo);
      const eb = ORDEN_EXTRA.indexOf(b.tipo);
      if (ea >= 0 || eb >= 0) {
        // Spec 033: dos renglones `porta_tag` empatan por tipo y su orden no es estable: el regalado primero, como en la vista previa.
        // Spec 042: igual con dos `nuevo_tag` de una entrega: primero los que se cobraron.
        return ea - eb || Number(piezasDeRegalo(b) > 0) - Number(piezasDeRegalo(a) > 0) || b.importeCentavos - a.importeCentavos;
      }
      return (numero(a.tagId) ?? '').localeCompare(numero(b.tagId) ?? '') || (a.desdeMes ?? '').localeCompare(b.desdeMes ?? '');
    });
    const vista: RenglonVistaDto[] = lineas.map((r) => ({
      tipo: r.tipo as RenglonVistaDto['tipo'],
      tagId: r.tagId,
      numero: numero(r.tagId),
      sinNumero: false,
      desdeMes: r.desdeMes ? normalizarMes(r.desdeMes) : null,
      hastaMes: r.hastaMes ? normalizarMes(r.hastaMes) : null,
      mesesCubiertos: r.mesesCubiertos,
      mesesCobrados: r.mesesCobrados,
      mesesRegalo: mesesDeRegalo(r),
      cantidadRegalo: piezasDeRegalo(r),
      vigenteHasta: r.vigenteHasta,
      cantidad: r.cantidad,
      precioUnitarioCentavos: r.precioUnitarioCentavos,
      importeCentavos: r.importeCentavos,
      ...(r.tipo === 'cuota_unidad' && casa ? { unidadId: casa.id, unidadClave: casa.clave, pagadoHastaAnterior: r.pagadoHastaAnterior ? normalizarMes(r.pagadoHastaAnterior) : null } : {}),
    }));

    const sustituido = t.sustituyeTicketId ? await this.m.findOneByOrFail(Ticket, { id: t.sustituyeTicketId, privadaId: t.privadaId }) : null;
    const sustituto = t.estado === 'anulado' ? await this.m.findOneBy(Ticket, { sustituyeTicketId: t.id, privadaId: t.privadaId }) : null;
    const devoluciones = t.conservaCobro ? await devolucionesDe(this.m, t.id) : [];
    const devuelta = devoluciones.find((d) => d.tipo === 'anulacion');
    const plazoNuevo = t.estado === 'anulado' ? await plazoParaSustituir(this.m, t) : null;
    // Spec 043: lo que sobró del saldo del anulado al que sustituye este ticket, devuelto al cobrarlo.
    const sobrante = sustituido?.conservaCobro ? (await devolucionesDe(this.m, sustituido.id)).find((d) => d.tipo === 'sobrante') : undefined;
    // Los plazos y la anulación pendiente son de la caja; el PDF del residente (contexto de sistema) no los usa.
    const enPanel = this.contexto.sesionOpcional() !== undefined;

    // Spec 044: el estado de la factura es de la caja; el PDF del residente no lo usa.
    const factura = enPanel && t.requiereFactura ? await this.m.findOneBy(SolicitudFactura, { ticketId: t.id }) : null;
    const vigente = factura?.estado === 'pendiente' ? await versionVigente(this.m, t.titularId) : null;
    const fiscales = !factura ? null : factura.estado === 'pendiente' ? vigente && vistaVersion(vigente) : await fiscalesGuardados(this.m, factura);
    const cambiaronDespuesDelCobro = !!factura && !mismosFiscales(fiscales, await fiscalesGuardados(this.m, t));

    const p = await this.m.findOneByOrFail(Privada, { id: t.privadaId });
    const hoy = hoyEnZona(p.zonaHoraria, this.config.keyloopHoy);
    const calendario = await calendarioDe(this.m, p.id);
    const entrada = (pagadoHasta: string | null) => ({ pagadoHasta, sinCobro: false, hoy, mesesGracia: p.mesesGracia, diasAviso: p.diasAviso, diaInicio: p.diaInicioPeriodo, diasParaPagar: p.diasParaPagar, calendario });
    const estado = (pagadoHasta: string | null) => estadoCobranza(entrada(pagadoHasta));
    const etiqueta = (pagadoHasta: string | null) => suspension(entrada(pagadoHasta));
    // Spec 036: la reactivación que llevó el cobro, de lo guardado en el renglón (`suspendido_desde_anterior` y `pagado_hasta_suspendido`).
    const reanudaDe = (r: TicketRenglon | undefined): ReanudaDto | null => {
      if (!r?.suspendidoDesdeAnterior) return null;
      const pagado = r.pagadoHastaSuspendido ? normalizarMes(r.pagadoHastaSuspendido) : null;
      return { desde: normalizarMes(r.suspendidoDesdeAnterior), pagadoHasta: pagado, adeudoPrevio: adeudoAlSuspender(pagado, r.suspendidoDesdeAnterior) };
    };
    const resultado: TagResultadoDto[] = tagIds.flatMap((tagId) => {
      const propias = lineas.filter((r) => r.tagId === tagId && r.hastaMes);
      if (propias.length === 0) return [];
      const primera = propias[0];
      const ultima = propias[propias.length - 1];
      const anterior = primera.pagadoHastaAnterior ? normalizarMes(primera.pagadoHastaAnterior) : null;
      return [{
        tagId,
        numero: numero(tagId) as string,
        sinNumero: false,
        estadoActual: estado(anterior),
        estadoNuevo: estado(ultima.hastaMes),
        suspensionActual: etiqueta(anterior),
        suspensionNueva: etiqueta(ultima.hastaMes),
        pagadoHastaAnterior: anterior,
        pagadoHastaNuevo: normalizarMes(ultima.hastaMes as string),
        reanuda: reanudaDe(propias.find((x) => x.suspendidoDesdeAnterior)),
      }];
    });

    return {
      id: t.id,
      folio: t.folio,
      estado: t.estado,
      fecha: t.creadoEn.toISOString(),
      titular: { id: titular.id, nombre: titular.nombre },
      cajero: cajero ? { id: cajero.id, nombre: cajero.nombre } : null,
      autor: autorTicket(t),
      metodo: t.metodo,
      referencia: t.referencia,
      observaciones: t.observaciones,
      requiereFactura: t.requiereFactura,
      factura: factura && { id: factura.id, estado: factura.estado as FacturaTicketDto['estado'], datosFiscales: fiscales, cambiaronDespuesDelCobro, folioFiscal: factura.folioFiscal, motivo: factura.motivoRechazo },
      anuladoEn: t.anuladoEn?.toISOString() ?? null,
      anuladoMotivo: t.anuladoMotivo,
      anuladoPor: persona(t.anuladoPor),
      anuladoAutorizoPor: persona(t.anuladoAutorizoPor),
      anulacionSinAutorizacion: t.anulacionSinAutorizacion,
      sustituyeA: sustituido ? await this.ligado(sustituido) : null,
      sustituidoPor: sustituto ? await this.ligado(sustituto) : null,
      devolucion: devolucionDto(devuelta),
      saldoSinDevolver: t.conservaCobro && plazoNuevo?.hasta
        ? { centavos: saldoDe(t, devoluciones), venceEn: plazoNuevo.hasta.toISOString(), estado: sustituto ? 'usado' : plazoNuevo.vencido ? 'perdido' : 'disponible' }
        : null,
      devolucionSobrante: devolucionDto(sobrante),
      saldoAplicadoCentavos: t.saldoAplicadoCentavos,
      ...(sustituido
        ? {
            saldoAFavorCentavos: t.saldoAplicadoCentavos + (sobrante?.montoCentavos ?? 0), porCobrarCentavos: t.totalCentavos - t.saldoAplicadoCentavos,
            porDevolverCentavos: sobrante?.montoCentavos ?? 0,
          }
        : {}),
      plazoAnular: enPanel && t.estado === 'vigente' ? plazoDto(await plazoParaAnular(this.m, t)) : null,
      plazoCobrarDeNuevo: plazoNuevo && !sustituto ? plazoDto(plazoNuevo) : null,
      anulacionPendiente: enPanel && t.estado === 'vigente' ? await this.anulacionPendiente(t.id) : null,
      tagsReutilizables: t.estado === 'anulado' && !sustituto ? await tagsReutilizables(this.m, t.privadaId, t.id, t.titularId) : [],
      cargoServicioCentavos: t.cargoServicioCentavos,
      // Spec 006: los TAGs con descuento siempre tienen renglón en el ticket, así que su número ya está leído.
      descuento: t.descuentoDetalle
        ? {
            alcance: t.descuentoDetalle.alcance,
            motivo: t.descuentoMotivo ?? '',
            tags: t.descuentoDetalle.alcance === 'tags' ? t.descuentoDetalle.tags.map((x) => ({ tagId: x.tagId, numero: numero(x.tagId) ?? '', montoCentavos: x.centavos })) : [],
          }
        : null,
      renglones: vista,
      ...(t.entregaTipo ? { entrega: { tipo: t.entregaTipo, leyenda: leyendaEntrega(t.entregaTipo, t.totalCentavos), deTag: renglones.some((r) => r.tipo === 'nuevo_tag' || r.tipo === 'reposicion') } } : {}),
      ...(cuota && casa
        ? {
            casa: {
              unidadId: casa.id, clave: casa.clave,
              estadoActual: estado(cuota.pagadoHastaAnterior ? normalizarMes(cuota.pagadoHastaAnterior) : null), estadoNuevo: estado(cuota.hastaMes),
              suspensionActual: etiqueta(cuota.pagadoHastaAnterior ? normalizarMes(cuota.pagadoHastaAnterior) : null), suspensionNueva: etiqueta(cuota.hastaMes),
              pagadoHastaAnterior: cuota.pagadoHastaAnterior ? normalizarMes(cuota.pagadoHastaAnterior) : null, pagadoHastaNuevo: normalizarMes(cuota.hastaMes as string),
              reanuda: reanudaDe(cuota),
              tagsCubiertos: await vistaTagsCubiertos(this.m, t.privadaId, casa.id),
            },
          }
        : {}),
      tags: resultado,
      subtotalCentavos: t.subtotalCentavos,
      ajusteCentavos: t.ajusteCentavos,
      descuentoCentavos: t.descuentoCentavos,
      extrasCentavos: t.extrasCentavos,
      totalSinIvaCentavos: t.baseIvaCentavos,
      ivaBp: t.ivaBp,
      ivaCentavos: t.ivaCentavos,
      totalCentavos: t.totalCentavos,
    };
  }

  /** Spec 043: la anulación por autorizar del ticket, con quién la pidió y lo que pidió devolver. */
  private async anulacionPendiente(ticketId: string): Promise<AnulacionPendienteDto | null> {
    const s = await this.m.findOneBy(Solicitud, { ticketId, tipo: 'anulacion', estado: 'pendiente' });
    if (!s) return null;
    const quien = await this.m.findOneBy(Usuario, { id: s.solicitadaPor });
    return {
      solicitudId: s.id, solicitadaPor: { id: s.solicitadaPor, nombre: quien?.nombre ?? '' }, motivo: s.motivo, en: s.creadoEn.toISOString(),
      devolucion: s.devolucionCentavos === null ? null : { montoCentavos: s.devolucionCentavos, metodo: s.devolucionMetodo },
    };
  }

  /** La respuesta de `POST /tickets`: el detalle más los TAGs que el ticket dio de alta, ya activos (003/REQ-24, REQ-26). */
  async respuesta(id: string): Promise<TicketCreadoDto> {
    const d = await this.detalle(id);
    const creados = await this.m.find(Tag, { where: { creadoPorTicketId: id }, order: { creadoEn: 'ASC', numero: 'ASC' } });
    const anteriores = creados.some((t) => t.reponeATagId) ? await this.m.find(Tag, { where: { id: In(creados.flatMap((t) => (t.reponeATagId ? [t.reponeATagId] : []))) } }) : [];
    const solicitud = await this.m.findOne(Solicitud, { where: { ticketId: id, tipo: 'descuento_libre' }, select: { id: true, estado: true } });
    return {
      ...d,
      folio: d.folio as number,
      solicitudDescuentoId: solicitud?.id ?? null,
      solicitudDescuentoEstado: (solicitud?.estado as TicketCreadoDto['solicitudDescuentoEstado']) ?? null,
      tagsCreados: creados.map((t): TagCreadoDto => {
        const anterior = anteriores.find((x) => x.id === t.reponeATagId);
        return {
          tagId: t.id, numero: t.numero, origen: anterior ? 'reposicion' : 'nuevo',
          reemplazaA: anterior ? { tagId: anterior.id, numero: anterior.numero } : null,
          pagadoHasta: t.pagadoHasta ? normalizarMes(t.pagadoHasta) : null,
        };
      }),
    };
  }

  /** Lista paginada. El cajero ve los suyos; `privada=todas` es solo del administrador (REQ-121). */
  async listar(q: ConsultaTicketsDto): Promise<PaginaTicketsDto> {
    const s = this.contexto.sesion();
    if (q.privada === 'todas' && !puede('reportes.ver', s.rol)) throw new ErrorApi(403, 'SIN_PERMISO', 'No tienes permiso para esta acción.');
    if (q.privada === 'todas' && s.rol !== 'administrador') {
      throw new ErrorApi(403, 'SIN_PERMISO', 'Solo el administrador ve todas las privadas.', { detalles: { rolRequerido: ['administrador'] } });
    }
    const pagina = q.pagina ?? 1;
    const tamano = q.tamano ?? 50;
    const todas = q.privada === 'todas';
    const filtros = this.m.createQueryBuilder(Ticket, 't').where(todas ? 't.privadaId IN (:...privadas)' : 't.privadaId = :privada', todas ? { privadas: s.privadas } : { privada: s.privadaActivaId });
    if (s.rol === 'cajero') filtros.andWhere('t.cajeroId = :yo', { yo: s.usuarioId });
    else if (q.cajeroId) filtros.andWhere('t.cajeroId = :cajero', { cajero: q.cajeroId });
    if (q.estado) filtros.andWhere('t.estado = :estado', { estado: q.estado });
    const privadas = await this.m.find(Privada, { where: { id: In(todas ? s.privadas : [s.privadaActivaId as string]) } });
    // El día es el de cada privada, como en el corte y el reporte (no el del servidor).
    if (q.desde || q.hasta) {
      filtros.andWhere(new Brackets((o) => privadas.forEach((p, i) => o.orWhere(
        [`t.privadaId = :p${i}`, ...(q.desde ? [`t.creadoEn >= (CAST(:desde AS timestamp) AT TIME ZONE :z${i})`] : []), ...(q.hasta ? [`t.creadoEn < ((CAST(:hasta AS timestamp) + interval '1 day') AT TIME ZONE :z${i})`] : [])].join(' AND '),
        { [`p${i}`]: p.id, [`z${i}`]: p.zonaHoraria, ...(q.desde ? { desde: q.desde } : {}), ...(q.hasta ? { hasta: q.hasta } : {}) },
      ))));
    }

    // Spec 043: el mismo dinero que el corte y el reporte (`CUENTA`, `ENTRO`); cada fila lleva lo suyo y suman el total.
    const [filas, cantidad] = await filtros.clone().orderBy('t.creadoEn', 'DESC').addOrderBy('t.id', 'DESC').skip((pagina - 1) * tamano).take(tamano).getManyAndCount();
    const sumas: { privadaId: string; tickets: string; total: string }[] = await filtros.clone().select('t.privadaId', 'privadaId').addSelect('count(*)', 'tickets').addSelect(`coalesce(sum(${ENTRO('t.')}) FILTER (WHERE ${CUENTA('t.')}), 0)`, 'total').groupBy('t.privadaId').getRawMany();

    const titulares = filas.length ? await this.m.find(Titular, { where: { id: In(filas.map((f) => f.titularId)) } }) : [];
    const idsCajeros = [...new Set(filas.map((f) => f.cajeroId).filter((x): x is string => x !== null))];
    const cajeros = idsCajeros.length ? await this.m.find(Usuario, { where: { id: In(idsCajeros) }, select: { id: true, nombre: true } }) : [];
    const nombreCajero = (t: Ticket) => (t.cajeroId ? cajeros.find((c) => c.id === t.cajeroId)?.nombre ?? '' : CAJERO_EN_LINEA);
    const nombrePrivada = (id: string) => privadas.find((p) => p.id === id)?.nombre ?? '';
    return {
      items: filas.map((t) => ({
        id: t.id, folio: t.folio, estado: t.estado, fecha: t.creadoEn.toISOString(), titular: titulares.find((x) => x.id === t.titularId)?.nombre ?? '',
        cajeroId: t.cajeroId, cajeroNombre: nombreCajero(t), autor: autorTicket(t), metodo: t.metodo, totalCentavos: t.totalCentavos, entroCentavos: entroDe(t), requiereFactura: t.requiereFactura, privada: { id: t.privadaId, nombre: nombrePrivada(t.privadaId) },
      })),
      cantidad,
      pagina,
      tamano,
      totalCentavos: sumas.reduce((a, x) => a + Number(x.total), 0),
      totalesPorPrivada: todas ? privadas.map((p) => ({ privadaId: p.id, nombre: p.nombre, tickets: Number(sumas.find((x) => x.privadaId === p.id)?.tickets ?? 0), totalCentavos: Number(sumas.find((x) => x.privadaId === p.id)?.total ?? 0) })) : null,
    };
  }
}
