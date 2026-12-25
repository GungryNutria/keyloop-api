import type { EntityManager } from 'typeorm';
import type { Config } from '../../comun/config';
import { ErrorApi } from '../../comun/error-api';
import { cubiertoPorCasa } from '../../core/casa';
import { normalizarMes, periodoDe, type Mes } from '../../core/meses';
import { precioMensual, sinCobroDeTipo, tarifaVigente, type Tarifa as TarifaCore } from '../../core/precios';
import { puede, type Rol } from '../../core/matriz';
import { pagadoAlReanudar, rechazoSuspension } from '../../core/suspendido';
import type { TipoTitular } from '../../core/tipos';
import { Tag, Tarifa, Titular, Unidad } from '../../db/entidades';
import type { BitacoraService } from '../bitacora/bitacora.service';
import { bloquearCasa, espejarCasa, modalidadBloqueada, modalidadCobro } from '../unidades/casa';
import { contextoEstado, estadoConReanudado } from './estado-tags';

/*
 * Spec 019: bloquear, validar y escribir una suspensión de TAG o de casa. Extraído tal cual de `TitularesService.suspension()` y
 * `UnidadesService.cambiarEstado()` (PR #71) para que la solicitud de suspensión (cajero) y su aprobación (supervisor o administrador)
 * usen las mismas reglas y el mismo orden de candados que el cambio directo.
 */

const NO_ENCONTRADO = () => new ErrorApi(404, 'NO_ENCONTRADO', 'No se encontró lo que buscas.');
const mes = (x: string | null): Mes | null => (x ? normalizarMes(x) : null);

export type AccionSuspensionApi = 'suspender' | 'reanudar';
export interface DatosSuspension {
  motivo?: string | null;
  desde?: string;
}
/** Quién queda en la bitácora: por omisión, el usuario de la sesión. Al aprobar una solicitud: quien la pidió y quien la autorizó. */
export interface QuienSuspende {
  usuarioId: string;
  autorizoId?: string;
}

/**
 * Spec 008 (P-15, P-16, R-7): la casa que paga por el titular si queda como residente activo con casa en una privada por casa,
 * bloqueada FOR SHARE (quien llama ya bloqueó al titular y bloquea sus TAGs después). Nula en los demás casos.
 */
export async function casaParaEspejo(m: EntityManager, privadaId: string, tipo: string, estado: string, unidadId: string | null | undefined): Promise<Unidad | null> {
  if (tipo !== 'residente' || estado !== 'activo' || !unidadId) return null;
  if ((await modalidadCobro(m, privadaId)) !== 'por_unidad') return null;
  return (await bloquearCasa(m, privadaId, unidadId, 'leer'))?.unidad ?? null;
}

export interface SuspensionTagBloqueada {
  tag: Tag;
  /** H: el periodo en curso. */
  h: Mes;
  motivo: string;
  /** Spec 036 (M1): al reanudar, el pagado hasta que queda (`pagadoAlReanudar`); `sinCobro` si el mes en curso ya estaba pagado (bitácora `causa: 'mes_pagado'`). */
  reanuda?: { pagadoHasta: Mes; sinCobro: boolean };
}

/**
 * Quién pide reanudar por la ruta nueva (`POST /tags/:id/reanudar`, `POST /unidades/:id/reanudar`, permiso `tag.reanudar`): sin él, el camino
 * es `POST …/estado` (`tag.estadoAdmin`). Por la ruta nueva, lo que no genera cobro por tarifa $0 sigue exigiendo `tag.estadoAdmin` (403) y
 * reanudar algo que ya no está suspendido es 409 `YA_REANUDADO`.
 */
export interface ViaReanudar {
  rol: Rol;
}

const REANUDAR_AL_COBRAR = () => new ErrorApi(422, 'REANUDAR_AL_COBRAR', 'Recarga la página: ahora se reactiva al cobrar.');

/**
 * Spec 036: reanudar por el camino directo (`POST …/estado`) solo queda para lo que no genera cobro: un TAG sin cobro o con tarifa $0, y una
 * casa sin residente activo o con cuota $0. Lo demás se reactiva al cobrar (el ticket lo reanuda): 422 `REANUDAR_AL_COBRAR`.
 */
async function tarifaDe(m: EntityManager, privadaId: string, hoy: string): Promise<TarifaCore | undefined> {
  return tarifaVigente(await m.find(Tarifa, { where: { privadaId } }) as unknown as TarifaCore[], hoy);
}

/**
 * Candados en el orden global, como `reactivar`: privada FOR SHARE → titular FOR SHARE → casa FOR SHARE (si aplica) → TAG FOR UPDATE;
 * luego las reglas (`rechazoSuspension`, `SUSPENDER_POR_CASA`, titular en baja, TAG no activo o sin cobro). Lanza el `ErrorApi`.
 */
export async function bloquearSuspensionTag(
  m: EntityManager, privadaId: string, config: Config, id: string, accion: AccionSuspensionApi, d: DatosSuspension, via?: ViaReanudar,
): Promise<SuspensionTagBloqueada> {
  await modalidadBloqueada(m, privadaId);
  const previo = await m.findOneBy(Tag, { id, privadaId });
  if (!previo) throw NO_ENCONTRADO();
  const titular = await m.createQueryBuilder(Titular, 't').setLock('pessimistic_read').where('t.id = :id AND t.privadaId = :p', { id: previo.titularId, p: privadaId }).getOneOrFail();
  const casa = await casaParaEspejo(m, privadaId, titular.tipo, titular.estado, titular.unidadId);
  const tag = await m.createQueryBuilder(Tag, 'g').setLock('pessimistic_write').where('g.id = :id', { id }).getOneOrFail();
  const ce = await contextoEstado(m, privadaId, config);
  const h = periodoDe(ce.hoy, ce.diaInicio);
  if (via && accion === 'reanudar' && tag.suspendidoDesde === null && tag.estadoAdmin === 'activo' && (d.motivo ?? '').trim() !== '') {
    throw new ErrorApi(409, 'YA_REANUDADO', `El TAG ${tag.numero} ya se había reactivado.`, { detalles: { tagId: tag.id, numero: tag.numero } });
  }
  const rechazo = rechazoSuspension({ accion, motivo: d.motivo, desdePedido: d.desde, periodoHoy: h, desdeActual: tag.suspendidoDesde, pagadoHasta: tag.pagadoHasta,
    estadoCobranza: estadoConReanudado({ pagadoHasta: tag.pagadoHasta, sinCobro: tag.sinCobro, reanudado: tag.reanudadoPeriodo }, ce).estado,
  });
  if (rechazo?.codigo === 'MOTIVO_REQUERIDO') throw new ErrorApi(rechazo.estado, rechazo.codigo, rechazo.mensaje);
  if (rechazo?.codigo === 'VALIDACION') {
    throw new ErrorApi(400, 'VALIDACION', 'Hay datos inválidos en la solicitud.', { campos: [{ campo: 'desde', codigo: 'invalido', mensaje: rechazo.mensaje }] });
  }
  if (casa && cubiertoPorCasa('por_unidad', { tipoTitular: titular.tipo as TipoTitular, titularActivo: true, unidadId: casa.id, sinCobro: tag.sinCobro, estadoAdmin: tag.estadoAdmin as 'activo' })) {
    throw new ErrorApi(422, 'SUSPENDER_POR_CASA', 'Este TAG lo cubre la cuota de su casa: se suspende o reanuda en la casa.', { detalles: { unidadId: casa.id } });
  }
  if (accion === 'suspender') {
    if (titular.estado === 'baja') throw new ErrorApi(409, 'TITULAR_EN_BAJA', 'El titular está dado de baja: no se puede suspender su TAG.');
    if (tag.estadoAdmin !== 'activo' || tag.sinCobro) {
      const porque = tag.sinCobro ? 'no se cobra' : `está ${tag.estadoAdmin}`;
      throw new ErrorApi(422, 'TRANSICION_INVALIDA', `No se puede suspender un TAG que ${porque}.`, { detalles: { estadoAdmin: tag.estadoAdmin, accion } });
    }
  }
  if (rechazo) throw new ErrorApi(rechazo.estado, rechazo.codigo, rechazo.mensaje, { detalles: { estadoAdmin: tag.estadoAdmin, accion } });
  let reanuda: SuspensionTagBloqueada['reanuda'];
  if (accion === 'reanudar') {
    reanuda = pagadoAlReanudar(tag.pagadoHasta, tag.suspendidoDesde as string, h, titular.tipo);
    // Spec 036 (M1): con el mes en curso ya pagado se reactiva sin cobrar (la misma función que la ficha). Si no, solo lo que no genera cobro
    // (TAG sin cobro o tarifa $0) tiene camino directo; lo demás se reactiva al cobrar.
    if (!reanuda.sinCobro) {
      if (tag.estadoAdmin === 'activo' && !tag.sinCobro) {
        const tarifa = await tarifaDe(m, privadaId, ce.hoy);
        const tipo = titular.tipo as TipoTitular;
        const precio = !tarifa ? 0 : tipo === 'escolar' ? tarifa.cicloEscolar : precioMensual(tarifa, tipo);
        if (!sinCobroDeTipo(tipo, tarifa ?? null) && (precio ?? 0) > 0) throw REANUDAR_AL_COBRAR();
      }
      // Lo que no genera cobro (TAG sin cobro o tarifa $0) y no está cubierto solo lo reanuda quien tiene `tag.estadoAdmin`.
      if (via && !puede('tag.estadoAdmin', via.rol)) throw new ErrorApi(403, 'SIN_PERMISO', 'No tienes permiso para esta acción.');
    }
  }
  return { tag, h, motivo: (d.motivo as string).trim(), reanuda };
}

/** Suspende el TAG ya bloqueado y validado (`bloquearSuspensionTag`): desde = H, sin tocar `pagado_hasta`. */
export async function suspenderTag(m: EntityManager, bitacora: BitacoraService, privadaId: string, b: SuspensionTagBloqueada, quien: QuienSuspende): Promise<void> {
  const { tag, h, motivo } = b;
  await m.update(Tag, { id: tag.id }, { suspendidoDesde: `${h}-01`, actualizadoEn: new Date(), actualizadoPor: quien.autorizoId ?? quien.usuarioId });
  await bitacora.registrar({
    entidad: 'tag', entidadId: tag.id, privadaId, accion: 'suspender', motivo, ...quienBitacora(quien),
    antes: { suspendidoDesde: null, pagadoHasta: mes(tag.pagadoHasta) }, despues: { suspendidoDesde: h },
  });
}

export interface SuspensionCasaBloqueada {
  unidad: Unidad;
  h: Mes;
  motivo: string;
  /** Spec 036 (M1): como en el TAG, el pagado hasta que queda al reanudar y si fue sin cobro. */
  reanuda?: { pagadoHasta: Mes; sinCobro: boolean };
}

/**
 * La casa (privada por casa; si no, 422 `SUSPENDER_POR_TAG`): privada FOR SHARE → unidad FOR NO KEY UPDATE → TAGs cubiertos FOR UPDATE
 * ORDER BY id (`bloquearCasa` 'escribir', como el cobro), y `rechazoSuspension`. Lanza el `ErrorApi`.
 */
export async function bloquearSuspensionCasa(
  m: EntityManager, privadaId: string, config: Config, id: string, accion: AccionSuspensionApi, d: DatosSuspension, via?: ViaReanudar,
): Promise<SuspensionCasaBloqueada> {
  if ((await modalidadBloqueada(m, privadaId)) !== 'por_unidad') {
    if (!(await m.existsBy(Unidad, { id, privadaId }))) throw NO_ENCONTRADO();
    throw new ErrorApi(422, 'SUSPENDER_POR_TAG', 'Esta privada cobra por TAG: se suspende cada TAG.');
  }
  const bloqueada = await bloquearCasa(m, privadaId, id, 'escribir');
  if (!bloqueada) throw NO_ENCONTRADO();
  const { unidad } = bloqueada; // sus TAGs cubiertos ya quedaron FOR UPDATE
  const ce = await contextoEstado(m, privadaId, config);
  const h = periodoDe(ce.hoy, ce.diaInicio);
  if (via && accion === 'reanudar' && unidad.suspendidaDesde === null && (d.motivo ?? '').trim() !== '') {
    throw new ErrorApi(409, 'YA_REANUDADO', `La casa ${unidad.clave} ya se había reactivado.`, { detalles: { unidadId: unidad.id, clave: unidad.clave } });
  }
  const rechazo = rechazoSuspension({ accion, motivo: d.motivo, desdePedido: d.desde, periodoHoy: h, desdeActual: unidad.suspendidaDesde, pagadoHasta: unidad.pagadoHasta,
    estadoCobranza: estadoConReanudado({ pagadoHasta: unidad.pagadoHasta, sinCobro: false, reanudado: unidad.reanudadaPeriodo }, ce).estado,
  });
  if (rechazo?.codigo === 'VALIDACION') {
    throw new ErrorApi(400, 'VALIDACION', 'Hay datos inválidos en la solicitud.', { campos: [{ campo: 'desde', codigo: 'invalido', mensaje: rechazo.mensaje }] });
  }
  if (rechazo) throw new ErrorApi(rechazo.estado, rechazo.codigo, rechazo.mensaje, rechazo.codigo === 'MOTIVO_REQUERIDO' ? {} : { detalles: { accion } });
  let reanuda: SuspensionCasaBloqueada['reanuda'];
  if (accion === 'reanudar') {
    reanuda = pagadoAlReanudar(unidad.pagadoHasta, unidad.suspendidaDesde as string, h, 'residente');
    if (!reanuda.sinCobro) {
      const cuota = (await tarifaDe(m, privadaId, ce.hoy))?.mensualUnidad ?? 0;
      const conResidente = await m.existsBy(Titular, { unidadId: id, privadaId, tipo: 'residente', estado: 'activo' });
      if (conResidente && cuota > 0) throw REANUDAR_AL_COBRAR();
      if (via && !puede('tag.estadoAdmin', via.rol)) throw new ErrorApi(403, 'SIN_PERMISO', 'No tienes permiso para esta acción.');
    }
  }
  return { unidad, h, motivo: (d.motivo as string).trim(), reanuda };
}

/**
 * Suspende o reanuda la casa ya bloqueada y validada. La unidad es la fuente (`suspendida_desde`, y `pagado_hasta` al reanudar, con
 * `pagadoHastaAlReanudar`) y `espejarCasa` lo copia a sus TAGs cubiertos. Bitácora: la unidad y cada TAG que cambió.
 */
export async function aplicarSuspensionCasa(
  m: EntityManager, bitacora: BitacoraService, privadaId: string, b: SuspensionCasaBloqueada, accion: AccionSuspensionApi, quien: QuienSuspende,
): Promise<void> {
  const { unidad, h, motivo } = b;
  const id = unidad.id;
  const escribe = quien.autorizoId ?? quien.usuarioId;
  const antes = { suspendidaDesde: mes(unidad.suspendidaDesde), pagadoHasta: mes(unidad.pagadoHasta) };
  const despues = accion === 'suspender'
    ? { suspendidaDesde: h, pagadoHasta: antes.pagadoHasta }
    : { suspendidaDesde: null, pagadoHasta: b.reanuda?.pagadoHasta ?? pagadoAlReanudar(unidad.pagadoHasta, unidad.suspendidaDesde as string, h, 'residente').pagadoHasta };
  await m.update(Unidad, { id }, {
    suspendidaDesde: despues.suspendidaDesde ? `${despues.suspendidaDesde}-01` : null, pagadoHasta: despues.pagadoHasta ? `${despues.pagadoHasta}-01` : null,
    actualizadoEn: new Date(), actualizadoPor: escribe,
  });
  // Spec 036 (M1): `causa: 'mes_pagado'` marca la reanudación sin cobro (el mes en curso ya estaba pagado).
  const causa = accion === 'reanudar' && b.reanuda?.sinCobro ? { causa: 'mes_pagado' } : {};
  await bitacora.registrar({ entidad: 'unidad', entidadId: id, privadaId, accion, motivo, antes, despues: { ...despues, ...causa }, ...quienBitacora(quien) });
  // Solo los TAGs que `espejarCasa` cambió dejan entrada (uno que ya coincidía con la casa no cambió de estado).
  for (const c of await espejarCasa(m, privadaId, [id], escribe)) {
    await bitacora.registrar({
      entidad: 'tag', entidadId: c.tagId, privadaId, accion, motivo, ...quienBitacora(quien),
      antes: { suspendidoDesde: mes(c.suspendidoAntes), pagadoHasta: mes(c.antes) },
      despues: { suspendidoDesde: mes(c.suspendidoDespues), pagadoHasta: mes(c.despues), unidadId: id, clave: unidad.clave, ...causa },
    });
  }
}

/** Sin `autorizoId` la bitácora toma al usuario de la sesión, como el cambio directo de siempre. */
function quienBitacora(q: QuienSuspende): { usuarioId?: string; autorizoId?: string } {
  return q.autorizoId ? { usuarioId: q.usuarioId, autorizoId: q.autorizoId } : {};
}
