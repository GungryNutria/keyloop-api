import type { EntityManager } from 'typeorm';
import type { Config } from '../../comun/config';
import { hoyEnZona } from '../../comun/hoy';
import { fueraPorAccesoPadres } from '../../core/acceso-padres';
import type { Calendario } from '../../core/calendario';
import { adeudoPrevio } from '../../core/conversion';
import { entraEnCarga, estadoCobranza, suspension } from '../../core/estado-cobranza';
import { diferenciaMeses, normalizarMes, periodoDe } from '../../core/meses';
import { noReactivable } from '../../core/reactivar';
import { estadoConReanudacion, reanudadoVigente, suspendidoVigente, suspensionConReanudacion, vistaSuspendido } from '../../core/suspendido';
import type { EstadoAdmin, EstadoCobranza, Suspension } from '../../core/tipos';
import { Privada, Tag, Ticket, Titular, Vehiculo } from '../../db/entidades';
import { In } from 'typeorm';
import { calendarioDe } from '../calendario/calendario';
import type { TagVistaDto } from './titulares.dto';

export interface ContextoEstado {
  hoy: string;
  mesesGracia: number;
  diasAviso: number;
  /** `privadas.dia_inicio_periodo` (spec 007). */
  diaInicio: number;
  /** `privadas.dias_para_pagar` (spec 017). */
  diasParaPagar: number;
  /** El calendario de cobro activo (SCRUM-92); nulo: corte fijo. */
  calendario: Calendario | null;
  /** `privadas.padres_suspendidos` (spec 028). */
  padresSuspendidos: boolean;
}

/** Hoy y las reglas de vigencia de la privada activa (con su día de inicio del periodo, spec 007, y sus días para pagar, spec 017). */
export async function contextoEstado(m: EntityManager, privadaId: string, config: Config): Promise<ContextoEstado> {
  const p = await m.findOneByOrFail(Privada, { id: privadaId });
  const calendario = await calendarioDe(m, privadaId);
  return { hoy: hoyEnZona(p.zonaHoraria, config.keyloopHoy), mesesGracia: p.mesesGracia, diasAviso: p.diasAviso, diaInicio: p.diaInicioPeriodo, diasParaPagar: p.diasParaPagar, calendario, padresSuspendidos: p.padresSuspendidos };
}

/**
 * Spec 028: el TAG está fuera de la carga solo por el switch de padres, es decir, la cobranza sí lo dejaría entrar. Uno moroso,
 * suspendido (019), cancelado o sin activar conserva su propio motivo (AC-4).
 */
export function accesoPadresSuspendido(tag: Tag, titular: Titular, c: ContextoEstado): boolean {
  if (titular.estado !== 'activo' || !fueraPorAccesoPadres(c.padresSuspendidos, titular)) return false;
  const { estado } = estadoConReanudado({ pagadoHasta: tag.pagadoHasta, sinCobro: tag.sinCobro, reanudado: tag.reanudadoPeriodo }, c);
  return entraEnCarga(estado, tag.estadoAdmin as EstadoAdmin, suspendidoVigente(tag.suspendidoDesde, c.hoy, c.diaInicio));
}

/**
 * Spec 041: lo que enseña la ficha de una persona o de una casa: por titular y número, su asignación más reciente, sea o no la actual (el TAG que
 * devolvió o que ya tiene otro sigue entre sus dados de baja). En el orden en que llegan.
 */
export function ultimaAsignacion(tags: readonly Tag[]): Tag[] {
  const ultima = new Map<string, Tag>();
  for (const t of tags) {
    const k = `${t.titularId}:${t.numero}`;
    const otra = ultima.get(k);
    if (!otra || t.asignacionActual || (!otra.asignacionActual && t.creadoEn > otra.creadoEn)) ultima.set(k, t);
  }
  return tags.filter((t) => ultima.get(`${t.titularId}:${t.numero}`) === t);
}

/** Spec 017 (S-4, D-9): de esos TAGs, los cancelados cuyo ticket de alta (`creado_por_ticket_id`) está anulado. */
export async function altasAnuladas(m: EntityManager, tags: readonly Tag[]): Promise<Set<string>> {
  const conTicket = tags.filter((t) => t.estadoAdmin === 'cancelado' && t.creadoPorTicketId);
  if (conTicket.length === 0) return new Set();
  const anulados = await m.find(Ticket, { where: { id: In([...new Set(conTicket.map((t) => t.creadoPorTicketId as string))]), estado: 'anulado' }, select: { id: true } });
  const ids = new Set(anulados.map((k) => k.id));
  return new Set(conTicket.filter((t) => ids.has(t.creadoPorTicketId as string)).map((t) => t.id));
}

/**
 * Estado de cobranza y etiqueta de un TAG o una casa con la reanudación vigente (spec 019): en el periodo en que se reanudó,
 * SUSPENDER cuenta como la ventana de pago (MOROSO, sin etiqueta). `estado_cobranza` no cambia; esto es una capa encima.
 */
export function estadoConReanudado(
  x: { pagadoHasta: string | null; sinCobro: boolean; reanudado: string | null }, c: ContextoEstado,
): { estado: EstadoCobranza; suspension: Suspension | null } {
  const entrada = { pagadoHasta: x.pagadoHasta, sinCobro: x.sinCobro, hoy: c.hoy, mesesGracia: c.mesesGracia, diasAviso: c.diasAviso, diaInicio: c.diaInicio, diasParaPagar: c.diasParaPagar, calendario: c.calendario };
  const reanudado = reanudadoVigente(x.reanudado, x.pagadoHasta, c.hoy, c.diaInicio);
  return { estado: estadoConReanudacion(estadoCobranza(entrada), reanudado), suspension: suspensionConReanudacion(suspension(entrada), reanudado) };
}

/**
 * El estado de cobranza se calcula al leer (REQ-99): no hay dónde capturarlo. `relacionados`: los TAGs entre los que se busca la
 * reposición. `anulados`: los ids de `altasAnuladas` (para `noReactivable`).
 */
export function vistaTag(
  t: Tag, titular: Titular, c: ContextoEstado, vehiculos: readonly Vehiculo[] = [], relacionados: readonly Tag[] = [], cubiertoPorCasa?: boolean, anulados: ReadonlySet<string> = new Set(),
): TagVistaDto {
  const v = t.vehiculoId ? vehiculos.find((x) => x.id === t.vehiculoId) : undefined;
  const { estado, suspension: etiqueta } = estadoConReanudado({ pagadoHasta: t.pagadoHasta, sinCobro: t.sinCobro, reanudado: t.reanudadoPeriodo }, c);
  const rel = (x: Tag | undefined) => (x ? { id: x.id, numero: x.numero } : null);
  const atrasado = estado === 'MOROSO' || estado === 'SUSPENDER';
  const reemplazadoPor = relacionados.find((x) => x.reponeATagId === t.id);
  return {
    id: t.id,
    numero: t.numero,
    pagadoHasta: t.pagadoHasta ? normalizarMes(t.pagadoHasta) : null,
    estadoCobranza: estado,
    suspension: etiqueta,
    mesesAtraso: atrasado ? diferenciaMeses(normalizarMes(t.pagadoHasta as string), periodoDe(c.hoy, c.diaInicio)) : 0,
    estadoAdmin: t.estadoAdmin as TagVistaDto['estadoAdmin'],
    noReactivable: noReactivable({ estadoAdmin: t.estadoAdmin, reasignado: t.asignacionActual === false, repuesto: reemplazadoPor !== undefined, anulado: anulados.has(t.id) }),
    sinCobro: t.sinCobro,
    vehiculo: v ? { id: v.id, descripcion: v.marcaModelo ?? '', placas: v.placas } : null,
    motivoEstado: t.motivoEstado,
    bajaEn: t.estadoAdmin === 'cancelado' && t.bajaEn ? t.bajaEn.toISOString() : null,
    reemplazaA: rel(t.reponeATagId ? relacionados.find((x) => x.id === t.reponeATagId) : undefined),
    reemplazadoPor: rel(reemplazadoPor),
    adeudoPrevio: t.sinCobro ? adeudoPrevio(t.pagadoHasta, t.sinCobroDesde, c.diaInicio) : null,
    suspendido: vistaSuspendido(t.suspendidoDesde, t.pagadoHasta, c.hoy, c.diaInicio, titular.tipo),
    accesoPadresSuspendido: accesoPadresSuspendido(t, titular, c),
    // Spec 008: solo se manda en cobro por casa; en por TAG la vista queda igual.
    ...(cubiertoPorCasa === undefined ? {} : { cubiertoPorCasa }),
  };
}

/** Los conteos de los TAGs de un titular que enseñan la búsqueda (REQ-36) y la lista de Caja (spec 056). */
export interface ResumenDeTags {
  /** Sin los cancelados. */
  total: number;
  activos: number;
  /** Activos en SUSPENDER (cualquier corte: la etiqueta "Moroso" de la web), sin contar los suspendidos (spec 019). */
  enSuspender: number;
  /** De `enSuspender`, los de 2 cortes o más (`suspension` MOROSO; spec 017, D-3). */
  morosos: number;
  /** Activos con suspensión vigente (spec 019). */
  suspendidos: number;
  /** Activos que nunca han pagado (SIN_PAGO), sin contar los suspendidos. */
  sinPago: number;
  accesoPadresSuspendido: boolean;
}

/** `propios`: los TAGs del titular. La regla en SQL, para filtrar y ordenar antes del límite, es `sqlEstadoTag` (cambian juntas). */
export function resumenDeTags(propios: readonly Tag[], titular: Titular | undefined, c: ContextoEstado): ResumenDeTags {
  const vivos = propios.filter((x) => x.estadoAdmin !== 'cancelado');
  const activos = vivos.filter((x) => x.estadoAdmin === 'activo');
  const estados = activos
    .filter((x) => !suspendidoVigente(x.suspendidoDesde, c.hoy, c.diaInicio))
    .map((x) => estadoConReanudado({ pagadoHasta: x.pagadoHasta, sinCobro: x.sinCobro, reanudado: x.reanudadoPeriodo }, c));
  return {
    total: vivos.length,
    activos: activos.length,
    enSuspender: estados.filter((e) => e.estado === 'SUSPENDER').length,
    morosos: estados.filter((e) => e.suspension === 'MOROSO').length,
    suspendidos: activos.length - estados.length,
    sinPago: estados.filter((e) => e.estado === 'SIN_PAGO').length,
    accesoPadresSuspendido: titular !== undefined && activos.some((x) => accesoPadresSuspendido(x, titular, c)),
  };
}
