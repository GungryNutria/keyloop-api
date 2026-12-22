import type { EntityManager } from 'typeorm';
import type { Config } from '../../comun/config';
import { ErrorApi } from '../../comun/error-api';
import { cubiertoPorCasa } from '../../core/casa';
import { pagadoHastaAlReanudar } from '../../core/conversion';
import { normalizarMes, periodoDe, type Mes } from '../../core/meses';
import { MOTIVO_SUSPENSION_AUTOMATICA, naceSuspendido, rechazoSuspension } from '../../core/suspendido';
import type { TipoTitular } from '../../core/tipos';
import { Tag, Titular, Unidad } from '../../db/entidades';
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
 * Spec 027: con `sinPagosEscribe` (convertir, cambiar de casa, reactivar), una casa sin ningún pago se toma FOR NO KEY UPDATE desde el
 * principio, porque `suspenderSinPagos` puede suspenderla y espejar a todos sus TAGs (sin escalar después un FOR SHARE). La lectura de
 * `pagado_hasta` previa al candado no bloquea: si un cobro le pone P entre ambas, el candado fuerte sobra pero no estorba; si una anulación
 * se lo quita, queda el FOR SHARE y la suspensión escala el candado (raro: la anulación toma la casa FOR NO KEY UPDATE y termina antes).
 */
export async function casaParaEspejo(
  m: EntityManager, privadaId: string, tipo: string, estado: string, unidadId: string | null | undefined, sinPagosEscribe = false,
): Promise<Unidad | null> {
  if (tipo !== 'residente' || estado !== 'activo' || !unidadId) return null;
  if ((await modalidadCobro(m, privadaId)) !== 'por_unidad') return null;
  if (sinPagosEscribe) {
    const [f]: { pagado_hasta: string | null }[] = await m.query('SELECT pagado_hasta FROM unidades WHERE id = $1 AND privada_id = $2', [unidadId, privadaId]);
    if (f && f.pagado_hasta === null) {
      return m.createQueryBuilder(Unidad, 'u').setLock('for_no_key_update').where('u.id = :id AND u.privadaId = :p', { id: unidadId, p: privadaId }).getOne();
    }
  }
  return (await bloquearCasa(m, privadaId, unidadId, 'leer'))?.unidad ?? null;
}

export interface SuspensionTagBloqueada {
  tag: Tag;
  /** H: el periodo en curso. */
  h: Mes;
  motivo: string;
}

/**
 * Candados en el orden global, como `reactivar`: privada FOR SHARE → titular FOR SHARE → casa FOR SHARE (si aplica) → TAG FOR UPDATE;
 * luego las reglas (`rechazoSuspension`, `SUSPENDER_POR_CASA`, titular en baja, TAG no activo o sin cobro). Lanza el `ErrorApi`.
 */
export async function bloquearSuspensionTag(
  m: EntityManager, privadaId: string, config: Config, id: string, accion: AccionSuspensionApi, d: DatosSuspension,
): Promise<SuspensionTagBloqueada> {
  await modalidadBloqueada(m, privadaId);
  const previo = await m.findOneBy(Tag, { id, privadaId });
  if (!previo) throw NO_ENCONTRADO();
  const titular = await m.createQueryBuilder(Titular, 't').setLock('pessimistic_read').where('t.id = :id AND t.privadaId = :p', { id: previo.titularId, p: privadaId }).getOneOrFail();
  const casa = await casaParaEspejo(m, privadaId, titular.tipo, titular.estado, titular.unidadId);
  const tag = await m.createQueryBuilder(Tag, 'g').setLock('pessimistic_write').where('g.id = :id', { id }).getOneOrFail();
  const ce = await contextoEstado(m, privadaId, config);
  const h = periodoDe(ce.hoy, ce.diaInicio);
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
  return { tag, h, motivo: (d.motivo as string).trim() };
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
}

/**
 * La casa (privada por casa; si no, 422 `SUSPENDER_POR_TAG`): privada FOR SHARE → unidad FOR NO KEY UPDATE → TAGs cubiertos FOR UPDATE
 * ORDER BY id (`bloquearCasa` 'escribir', como el cobro), y `rechazoSuspension`. Lanza el `ErrorApi`.
 */
export async function bloquearSuspensionCasa(
  m: EntityManager, privadaId: string, config: Config, id: string, accion: AccionSuspensionApi, d: DatosSuspension,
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
  const rechazo = rechazoSuspension({ accion, motivo: d.motivo, desdePedido: d.desde, periodoHoy: h, desdeActual: unidad.suspendidaDesde, pagadoHasta: unidad.pagadoHasta,
    estadoCobranza: estadoConReanudado({ pagadoHasta: unidad.pagadoHasta, sinCobro: false, reanudado: unidad.reanudadaPeriodo }, ce).estado,
  });
  if (rechazo?.codigo === 'VALIDACION') {
    throw new ErrorApi(400, 'VALIDACION', 'Hay datos inválidos en la solicitud.', { campos: [{ campo: 'desde', codigo: 'invalido', mensaje: rechazo.mensaje }] });
  }
  if (rechazo) throw new ErrorApi(rechazo.estado, rechazo.codigo, rechazo.mensaje, rechazo.codigo === 'MOTIVO_REQUERIDO' ? {} : { detalles: { accion } });
  return { unidad, h, motivo: (d.motivo as string).trim() };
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
    : { suspendidaDesde: null, pagadoHasta: pagadoHastaAlReanudar(unidad.pagadoHasta, unidad.suspendidaDesde as string, h) };
  await m.update(Unidad, { id }, {
    suspendidaDesde: despues.suspendidaDesde ? `${despues.suspendidaDesde}-01` : null, pagadoHasta: despues.pagadoHasta ? `${despues.pagadoHasta}-01` : null,
    ...(accion === 'reanudar' ? { reanudadaPeriodo: `${h}-01` } : {}),
    actualizadoEn: new Date(), actualizadoPor: escribe,
  });
  await bitacora.registrar({ entidad: 'unidad', entidadId: id, privadaId, accion, motivo, antes, despues, ...quienBitacora(quien) });
  // Solo los TAGs que `espejarCasa` cambió dejan entrada (uno que ya coincidía con la casa no cambió de estado).
  for (const c of await espejarCasa(m, privadaId, [id], escribe)) {
    await bitacora.registrar({
      entidad: 'tag', entidadId: c.tagId, privadaId, accion, motivo, ...quienBitacora(quien),
      antes: { suspendidoDesde: mes(c.suspendidoAntes), pagadoHasta: mes(c.antes) },
      despues: { suspendidoDesde: mes(c.suspendidoDespues), pagadoHasta: mes(c.despues), unidadId: id, clave: unidad.clave },
    });
  }
}

/*
 * Spec 027: suspensión automática de lo que nunca ha registrado un pago. No lleva columna propia: es suspendido con `pagado_hasta`
 * nulo (`core/suspendido.ts#suspensionAutomatica`). Sin solicitud ni devolución (no hay nada pagado que devolver). Quien llama ya
 * bloqueó, en el orden global, la casa (si aplica) y los TAGs que pasa; la bitácora la firma el autor del contexto.
 */

const mesONulo = (x: string | null): Mes | null => (x ? normalizarMes(x) : null);

/** Lo que suspendió `suspenderSinPagos`: TAGs por su cuenta y casas (con sus TAGs cubiertos, por `espejarCasa`). */
export interface SuspendidosSinPagos {
  tags: string[];
  casas: string[];
}

/**
 * Spec 027 (R1, R2, P2): de los TAGs dados, los que nacen suspendidos (`naceSuspendido`: activos, con cobro, sin pagos y sin
 * suspensión, de un titular activo) quedan suspendidos desde H. Si lo cubre su casa (privada por casa), se suspende la casa (si
 * tampoco tiene pagos) y `espejarCasa` lo copia a sus TAGs cubiertos. Los de visita y personal especial importados (P5) no se pasan.
 */
export async function suspenderSinPagos(
  m: EntityManager, bitacora: BitacoraService, config: Config, privadaId: string, tagIds: readonly string[], usuarioId: string | null,
): Promise<SuspendidosSinPagos> {
  const ids = [...new Set(tagIds)];
  if (ids.length === 0) return { tags: [], casas: [] };
  const filas: { id: string; tipo: string; unidad_id: string | null; suspendido: string | null }[] = await m.query(
    `SELECT g.id, t.tipo, t.unidad_id, g.suspendido_desde::text AS suspendido FROM tags g JOIN titulares t ON t.id = g.titular_id
     WHERE g.privada_id = $1 AND g.id = ANY ($2::uuid[]) AND g.estado_admin = 'activo' AND NOT g.sin_cobro AND g.pagado_hasta IS NULL AND t.estado = 'activo'
     ORDER BY g.id`,
    [privadaId, ids],
  );
  if (filas.length === 0) return { tags: [], casas: [] };
  const ce = await contextoEstado(m, privadaId, config);
  const h = periodoDe(ce.hoy, ce.diaInicio);
  const porCasa = (await modalidadCobro(m, privadaId)) === 'por_unidad';
  const deCasa = (f: (typeof filas)[number]): boolean =>
    porCasa && cubiertoPorCasa('por_unidad', { tipoTitular: f.tipo as TipoTitular, titularActivo: true, unidadId: f.unidad_id, sinCobro: false, estadoAdmin: 'activo' });
  const porTag = filas.filter((f) => !deCasa(f) && naceSuspendido({ estadoAdmin: 'activo', sinCobro: false, pagadoHasta: null, suspendidoDesde: f.suspendido })).map((f) => f.id);
  if (porTag.length > 0) {
    await m.query(
      'UPDATE tags SET suspendido_desde = $2, actualizado_en = now(), actualizado_por = $3 WHERE id = ANY ($1::uuid[]) AND suspendido_desde IS NULL AND pagado_hasta IS NULL',
      [porTag, `${h}-01`, usuarioId],
    );
    for (const id of porTag) {
      await bitacora.registrar({
        entidad: 'tag', entidadId: id, privadaId, accion: 'suspender', motivo: MOTIVO_SUSPENSION_AUTOMATICA,
        antes: { suspendidoDesde: null, pagadoHasta: null }, despues: { suspendidoDesde: h, automatica: true },
      });
    }
  }
  const casas = await suspenderCasasSinPagos(m, bitacora, privadaId, [...new Set(filas.filter(deCasa).map((f) => f.unidad_id as string))], h, usuarioId);
  return { tags: porTag, casas };
}

/**
 * Spec 027 (P2): suspende desde H las casas dadas que nunca han pagado cuota y cubren al menos un TAG (solo en una privada por casa) y
 * lo espeja en sus TAGs cubiertos. Bitácora: la unidad y cada TAG que cambió. Devuelve las casas suspendidas.
 */
export async function suspenderCasasSinPagos(
  m: EntityManager, bitacora: BitacoraService, privadaId: string, unidadIds: readonly string[], h: Mes, usuarioId: string | null,
): Promise<string[]> {
  if (unidadIds.length === 0) return [];
  const [filas]: [{ id: string; clave: string }[], number] = await m.query(
    `UPDATE unidades u SET suspendida_desde = $3, actualizado_en = now(), actualizado_por = $4
     WHERE u.privada_id = $1 AND u.id = ANY ($2::uuid[]) AND u.pagado_hasta IS NULL AND u.suspendida_desde IS NULL
       AND EXISTS (SELECT 1 FROM privadas p WHERE p.id = $1 AND p.modalidad_cobro = 'por_unidad')
       AND EXISTS (SELECT 1 FROM tags g JOIN titulares t ON t.id = g.titular_id
                   WHERE g.privada_id = $1 AND g.estado_admin <> 'cancelado' AND NOT g.sin_cobro AND t.unidad_id = u.id AND t.tipo = 'residente' AND t.estado = 'activo')
     RETURNING u.id, u.clave`,
    [privadaId, [...unidadIds], `${h}-01`, usuarioId],
  );
  if (filas.length === 0) return [];
  for (const u of [...filas].sort((a, b) => a.id.localeCompare(b.id))) {
    await bitacora.registrar({
      entidad: 'unidad', entidadId: u.id, privadaId, accion: 'suspender', motivo: MOTIVO_SUSPENSION_AUTOMATICA,
      antes: { suspendidaDesde: null, pagadoHasta: null }, despues: { suspendidaDesde: h, pagadoHasta: null, automatica: true },
    });
  }
  const clave = new Map(filas.map((u) => [u.id, u.clave]));
  for (const c of await espejarCasa(m, privadaId, filas.map((u) => u.id), usuarioId)) {
    const unidadId = await unidadDeTag(m, c.tagId);
    await bitacora.registrar({
      entidad: 'tag', entidadId: c.tagId, privadaId, accion: 'suspender', motivo: MOTIVO_SUSPENSION_AUTOMATICA,
      antes: { suspendidoDesde: mesONulo(c.suspendidoAntes), pagadoHasta: mesONulo(c.antes) },
      despues: { suspendidoDesde: mesONulo(c.suspendidoDespues), pagadoHasta: mesONulo(c.despues), unidadId, clave: clave.get(unidadId as string) ?? null, automatica: true },
    });
  }
  return filas.map((u) => u.id);
}

/** La casa del titular del TAG (`titulares.unidad_id`): la que lo cubre. */
async function unidadDeTag(m: EntityManager, tagId: string): Promise<string | null> {
  const [f]: { unidad_id: string | null }[] = await m.query('SELECT t.unidad_id FROM tags g JOIN titulares t ON t.id = g.titular_id WHERE g.id = $1', [tagId]);
  return f?.unidad_id ?? null;
}

/**
 * Spec 027 (P1, P4): quita la suspensión automática de los TAGs dados (por su cuenta) que ya no cumplen la regla: ya tienen un pago (el
 * ticket que cobró el mes en curso, o la fecha de pago del Excel) o quedaron cancelados (la importación). Quien llama sabe cuáles eran
 * automáticas: las lee ANTES de escribir el pagado hasta, porque después ya no se distinguen de una manual. Sin `reanudado_periodo`:
 * el pagado hasta nuevo ya decide su estado. Devuelve los TAGs a los que se les quitó.
 */
export async function quitarSuspensionAutomatica(
  m: EntityManager, bitacora: BitacoraService, privadaId: string, tagIds: readonly string[], usuarioId: string | null, motivo: string,
): Promise<string[]> {
  if (tagIds.length === 0) return [];
  const [filas]: [{ id: string; desde: string; pagado: string | null }[], number] = await m.query(
    `UPDATE tags g SET suspendido_desde = NULL, actualizado_en = now(), actualizado_por = $3 FROM tags viejo
     WHERE g.privada_id = $1 AND g.id = ANY ($2::uuid[]) AND viejo.id = g.id AND g.suspendido_desde IS NOT NULL
       AND (g.pagado_hasta IS NOT NULL OR g.estado_admin = 'cancelado')
     RETURNING g.id, viejo.suspendido_desde::text AS desde, g.pagado_hasta::text AS pagado`,
    [privadaId, [...tagIds], usuarioId],
  );
  for (const f of [...filas].sort((a, b) => a.id.localeCompare(b.id))) {
    await bitacora.registrar({
      entidad: 'tag', entidadId: f.id, privadaId, accion: 'reanudar', motivo,
      antes: { suspendidoDesde: normalizarMes(f.desde), pagadoHasta: null }, despues: { suspendidoDesde: null, pagadoHasta: mesONulo(f.pagado), automatica: true },
    });
  }
  return filas.map((f) => f.id);
}

/**
 * Spec 027 (P1, P2, P4): lo mismo para las casas (privada por casa) que ya tienen cuota pagada, y `espejarCasa` lo copia a sus TAGs
 * cubiertos. Bitácora: la unidad y cada TAG que cambió.
 */
export async function quitarSuspensionAutomaticaCasas(
  m: EntityManager, bitacora: BitacoraService, privadaId: string, unidadIds: readonly string[], usuarioId: string | null, motivo: string,
): Promise<string[]> {
  if (unidadIds.length === 0) return [];
  const [filas]: [{ id: string; clave: string; desde: string; pagado: string }[], number] = await m.query(
    `UPDATE unidades u SET suspendida_desde = NULL, actualizado_en = now(), actualizado_por = $3 FROM unidades vieja
     WHERE u.privada_id = $1 AND u.id = ANY ($2::uuid[]) AND vieja.id = u.id AND u.suspendida_desde IS NOT NULL AND u.pagado_hasta IS NOT NULL
     RETURNING u.id, u.clave, vieja.suspendida_desde::text AS desde, u.pagado_hasta::text AS pagado`,
    [privadaId, [...unidadIds], usuarioId],
  );
  if (filas.length === 0) return [];
  for (const u of [...filas].sort((a, b) => a.id.localeCompare(b.id))) {
    await bitacora.registrar({
      entidad: 'unidad', entidadId: u.id, privadaId, accion: 'reanudar', motivo,
      antes: { suspendidaDesde: normalizarMes(u.desde), pagadoHasta: null }, despues: { suspendidaDesde: null, pagadoHasta: normalizarMes(u.pagado), automatica: true },
    });
  }
  const clave = new Map(filas.map((u) => [u.id, u.clave]));
  for (const c of await espejarCasa(m, privadaId, filas.map((u) => u.id), usuarioId)) {
    if (c.suspendidoAntes === c.suspendidoDespues) continue;
    const unidadId = await unidadDeTag(m, c.tagId);
    await bitacora.registrar({
      entidad: 'tag', entidadId: c.tagId, privadaId, accion: 'reanudar', motivo,
      antes: { suspendidoDesde: mesONulo(c.suspendidoAntes), pagadoHasta: mesONulo(c.antes) },
      despues: { suspendidoDesde: null, pagadoHasta: mesONulo(c.despues), unidadId, clave: clave.get(unidadId as string) ?? null, automatica: true },
    });
  }
  return filas.map((u) => u.id);
}

/** Sin `autorizoId` la bitácora toma al usuario de la sesión, como el cambio directo de siempre. */
function quienBitacora(q: QuienSuspende): { usuarioId?: string; autorizoId?: string } {
  return q.autorizoId ? { usuarioId: q.usuarioId, autorizoId: q.autorizoId } : {};
}
