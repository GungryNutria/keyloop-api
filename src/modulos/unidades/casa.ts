import type { EntityManager } from 'typeorm';
import { casaDispareja, ModalidadCobro, pagadoInicialCasa } from '../../core/casa';
import type { EstadoCobranza, Suspension } from '../../core/tipos';
import { diferenciaMeses, normalizarMes, periodoDe } from '../../core/meses';
import { vistaSuspendido, type VistaSuspendido } from '../../core/suspendido';
import { In } from 'typeorm';
import { Privada, Tag, Titular, Unidad, Vehiculo } from '../../db/entidades';
import { estadoConReanudado, type ContextoEstado } from '../titulares/estado-tags';

/**
 * Cobro por casa (spec 008, R-2, R-7). `unidades.pagado_hasta` es la fuente de verdad y se espeja en `tags.pagado_hasta` de
 * cada TAG cubierto, en la misma transacción y SIEMPRE con `espejarCasa`: así ningún lector de `tags.pagado_hasta` (carga al
 * panel, búsqueda, residentes, importación, estado SQL) cambia.
 * Orden de bloqueo: privada (FOR SHARE al cobrar, anular, convertir, cambiar de casa o importar; FOR NO KEY UPDATE al cambiar la modalidad) → titular → unidad (FOR NO
 * KEY UPDATE al cobrar o anular, FOR SHARE al convertir o cambiar de casa) → TAGs ORDER BY id. NO KEY: un FOR UPDATE choca con el
 * FOR KEY SHARE que toma cada INSERT con FK a la fila (renglones, titulares, bitácora), que no cambia la casa.
 */

/**
 * TAGs que cubre la cuota de la casa (P-1): no cancelados y con cobro, de titulares residentes activos cuya casa
 * (`titulares.unidad_id`, no `tags.unidad_id`: los importados no la tienen) es la unidad. Misma regla que `core/casa.ts#cubiertoPorCasa`.
 * El subquery no bloquea a los titulares (un FOR UPDATE sobre ellos chocaría con el FOR SHARE del cobro de otro titular de la casa).
 */
const CUBIERTOS = `g.privada_id = $1 AND g.estado_admin <> 'cancelado' AND NOT g.sin_cobro
  AND g.titular_id IN (SELECT t.id FROM titulares t WHERE t.privada_id = $1 AND t.unidad_id = ANY ($2::uuid[]) AND t.tipo = 'residente' AND t.estado = 'activo')`;

export interface TagCubierto {
  id: string;
  numero: string;
  titularId: string;
  /** La casa (`titulares.unidad_id`). */
  unidadId: string;
  /** `AAAA-MM-DD` (día 1) o nulo. */
  pagadoHasta: string | null;
  /** Spec 019: `tags.reanudado_periodo` (`AAAA-MM-DD`, día 1) o nulo. */
  reanudadoPeriodo: string | null;
}

export async function modalidadCobro(m: EntityManager, privadaId: string): Promise<ModalidadCobro> {
  return (await m.findOneByOrFail(Privada, { id: privadaId })).modalidadCobro as ModalidadCobro;
}

/**
 * La modalidad leída con la privada FOR SHARE: mientras viva la transacción nadie la cambia (el cambio de modalidad toma la privada
 * FOR NO KEY UPDATE antes que las casas). Va antes que cualquier otro bloqueo: nadie toma la privada después de un titular o una unidad.
 */
export async function modalidadBloqueada(m: EntityManager, privadaId: string): Promise<ModalidadCobro> {
  const [fila]: { modalidad_cobro: ModalidadCobro }[] = await m.query('SELECT modalidad_cobro FROM privadas WHERE id = $1 FOR SHARE', [privadaId]);
  return fila.modalidad_cobro;
}

/** Para cambiar la modalidad: la privada FOR NO KEY UPDATE (espera a los cobros y anulaciones en curso; no choca con las FK). */
export async function bloquearPrivada(m: EntityManager, privadaId: string): Promise<ModalidadCobro> {
  const [fila]: { modalidad_cobro: ModalidadCobro }[] = await m.query('SELECT modalidad_cobro FROM privadas WHERE id = $1 FOR NO KEY UPDATE', [privadaId]);
  return fila.modalidad_cobro;
}

/**
 * El instante de la base, para pedirlo ya con la privada bloqueada (spec 028): los cambios del switch de padres y del ciclo (FOR NO KEY
 * UPDATE) y la generación de la carga (FOR SHARE) quedan ordenados entre sí. `now()` no sirve: es el inicio de la transacción, antes de
 * esperar el candado.
 */
export async function instanteDeLaBase(m: EntityManager): Promise<Date> {
  const [{ ahora }]: { ahora: Date }[] = await m.query('SELECT clock_timestamp() AS ahora');
  return ahora;
}

/** Los TAGs cubiertos por las casas, por id; con `bloquear`, FOR UPDATE (solo las filas de `tags`). */
export async function tagsCubiertos(m: EntityManager, privadaId: string, unidadIds: string[], bloquear = false): Promise<TagCubierto[]> {
  if (unidadIds.length === 0) return [];
  const filas: { id: string; numero: string; titular_id: string; unidad_id: string; pagado_hasta: string | null; reanudado: string | null }[] = await m.query(
    `SELECT g.id, g.numero, g.titular_id, (SELECT d.unidad_id FROM titulares d WHERE d.id = g.titular_id) AS unidad_id, g.pagado_hasta::text AS pagado_hasta,
       g.reanudado_periodo::text AS reanudado FROM tags g WHERE ${CUBIERTOS} ORDER BY g.id${bloquear ? ' FOR UPDATE OF g' : ''}`,
    [privadaId, unidadIds],
  );
  return filas.map((f) => ({ id: f.id, numero: f.numero, titularId: f.titular_id, unidadId: f.unidad_id, pagadoHasta: f.pagado_hasta, reanudadoPeriodo: f.reanudado }));
}

/**
 * Bloquea la casa antes que los TAGs (R-7). `escribir` (cobrar, anular): la unidad FOR NO KEY UPDATE y después sus TAGs cubiertos
 * FOR UPDATE ORDER BY id. `leer` (convertir, cambiar de casa): la unidad FOR SHARE; los TAGs los bloquea quien llama (los de su titular).
 * Nulo si la unidad no es de la privada.
 */
export async function bloquearCasa(m: EntityManager, privadaId: string, unidadId: string, modo: 'escribir' | 'leer'): Promise<{ unidad: Unidad; tags: TagCubierto[] } | null> {
  const unidad = await m.createQueryBuilder(Unidad, 'u').setLock(modo === 'escribir' ? 'for_no_key_update' : 'pessimistic_read').where('u.id = :id AND u.privadaId = :p', { id: unidadId, p: privadaId }).getOne();
  if (!unidad) return null;
  return { unidad, tags: modo === 'escribir' ? await tagsCubiertos(m, privadaId, [unidadId], true) : [] };
}

export interface CambioEspejo {
  tagId: string;
  numero: string;
  antes: string | null;
  despues: string | null;
  /** Spec 019: `suspendido_desde` antes y después (la casa también espeja su suspensión). */
  suspendidoAntes: string | null;
  suspendidoDespues: string | null;
}

/**
 * Copia `unidades.pagado_hasta`, `unidades.suspendida_desde` y `unidades.reanudada_periodo` (spec 019) a los TAGs cubiertos que difieren (único escritor de
 * `tags.pagado_hasta` y `tags.suspendido_desde` en `por_unidad`).
 * Nunca escribe si la privada no cobra por casa (la condición va en el mismo UPDATE): en `por_tag` cada TAG es su propia fuente.
 * `titularId` lo limita a los TAGs de ese titular (conversión y cambio de casa, que solo bloquean los suyos). Devuelve lo que cambió
 * (el `FROM tags viejo` lee el valor previo a este UPDATE).
 */
export async function espejarCasa(m: EntityManager, privadaId: string, unidadIds: string[], usuarioId: string | null, titularId?: string): Promise<CambioEspejo[]> {
  if (unidadIds.length === 0) return [];
  const [filas]: [{ id: string; numero: string; antes: string | null; despues: string | null; susp_antes: string | null; susp_despues: string | null }[], number] = await m.query(
    `UPDATE tags g SET pagado_hasta = u.pagado_hasta, suspendido_desde = u.suspendida_desde, reanudado_periodo = u.reanudada_periodo, actualizado_en = now(), actualizado_por = $3
     FROM titulares dueno, unidades u, tags viejo
     WHERE ${CUBIERTOS} AND dueno.id = g.titular_id AND u.id = dueno.unidad_id AND u.privada_id = $1 AND viejo.id = g.id
       AND (g.pagado_hasta IS DISTINCT FROM u.pagado_hasta OR g.suspendido_desde IS DISTINCT FROM u.suspendida_desde
            OR g.reanudado_periodo IS DISTINCT FROM u.reanudada_periodo)
       AND EXISTS (SELECT 1 FROM privadas p WHERE p.id = $1 AND p.modalidad_cobro = 'por_unidad')${titularId ? ' AND g.titular_id = $4' : ''}
     RETURNING g.id, g.numero, viejo.pagado_hasta::text AS antes, g.pagado_hasta::text AS despues,
       viejo.suspendido_desde::text AS susp_antes, g.suspendido_desde::text AS susp_despues`,
    titularId ? [privadaId, unidadIds, usuarioId, titularId] : [privadaId, unidadIds, usuarioId],
  );
  return filas.map((f) => ({ tagId: f.id, numero: f.numero, antes: f.antes, despues: f.despues, suspendidoAntes: f.susp_antes, suspendidoDespues: f.susp_despues }));
}

export interface CasaVista {
  unidadId: string;
  clave: string;
  /** `AAAA-MM`; nulo si la casa nunca ha pagado. */
  pagadoHasta: string | null;
  estadoCobranza: EstadoCobranza;
  /** Spec 017 (D-3): etiqueta de SUSPENDER; nulo en otro estado. */
  suspension: Suspension | null;
  mesesAtraso: number;
  /** Spec 019: nulo si la casa no está suspendida. */
  suspendido: VistaSuspendido | null;
}

/** Estado de la casa: la regla del núcleo con el mismo día de inicio que un TAG (spec 008; ADR 0005). */
export function vistaCasa(u: Unidad, c: ContextoEstado): CasaVista {
  const { estado, suspension: etiqueta } = estadoConReanudado({ pagadoHasta: u.pagadoHasta, sinCobro: false, reanudado: u.reanudadaPeriodo }, c);
  const atrasado = estado === 'MOROSO' || estado === 'SUSPENDER';
  return {
    unidadId: u.id,
    clave: u.clave,
    pagadoHasta: u.pagadoHasta ? normalizarMes(u.pagadoHasta) : null,
    estadoCobranza: estado,
    suspension: etiqueta,
    mesesAtraso: atrasado ? diferenciaMeses(normalizarMes(u.pagadoHasta as string), periodoDe(c.hoy, c.diaInicio)) : 0,
    suspendido: vistaSuspendido(u.suspendidaDesde, u.pagadoHasta, c.hoy, c.diaInicio, 'residente'),
  };
}

export interface TagCubiertoVista {
  tagId: string;
  numero: string;
  titularId: string;
  /** Nombre del titular: puede ser otro residente de la misma casa. */
  titular: string;
  vehiculo: { id: string; descripcion: string; placas: string | null } | null;
}

/** Los TAGs que cubre la casa con su titular y su vehículo, por número (solo lectura; la web los muestra sin acciones). */
export async function vistaTagsCubiertos(m: EntityManager, privadaId: string, unidadId: string, tags?: TagCubierto[]): Promise<TagCubiertoVista[]> {
  const lista = tags ?? (await tagsCubiertos(m, privadaId, [unidadId]));
  if (lista.length === 0) return [];
  const conVehiculo = await m.find(Tag, { where: { id: In(lista.map((x) => x.id)) }, select: { id: true, vehiculoId: true } });
  const idsVehiculo = conVehiculo.flatMap((x) => (x.vehiculoId ? [x.vehiculoId] : []));
  const [titulares, vehiculos] = await Promise.all([
    m.find(Titular, { where: { id: In([...new Set(lista.map((x) => x.titularId))]) }, select: { id: true, nombre: true } }),
    idsVehiculo.length ? m.find(Vehiculo, { where: { id: In(idsVehiculo) } }) : Promise.resolve([] as Vehiculo[]),
  ]);
  return [...lista].sort((a, b) => a.numero.localeCompare(b.numero)).map((x) => {
    const v = vehiculos.find((y) => y.id === conVehiculo.find((c) => c.id === x.id)?.vehiculoId);
    return { tagId: x.id, numero: x.numero, titularId: x.titularId, titular: titulares.find((t) => t.id === x.titularId)?.nombre ?? '', vehiculo: v ? { id: v.id, descripcion: v.marcaModelo ?? '', placas: v.placas } : null };
  });
}

/** Bloquea FOR NO KEY UPDATE, por id, las casas de la privada (todas, o las indicadas) y devuelve sus ids. */
export async function bloquearUnidades(m: EntityManager, privadaId: string, unidadIds?: string[]): Promise<string[]> {
  const filas: { id: string }[] = await m.query(
    `SELECT id FROM unidades WHERE privada_id = $1${unidadIds ? ' AND id = ANY ($2::uuid[])' : ''} ORDER BY id FOR NO KEY UPDATE`,
    unidadIds ? [privadaId, unidadIds] : [privadaId],
  );
  return filas.map((f) => f.id);
}

/** Cuántas casas tienen TAGs cubiertos con pagados distintos (P-13); no escribe ni bloquea. */
export async function contarDisparejas(m: EntityManager, privadaId: string): Promise<{ casas: number; casasDisparejas: number }> {
  const ids = ((await m.query('SELECT id FROM unidades WHERE privada_id = $1', [privadaId])) as { id: string }[]).map((f) => f.id);
  const porCasa = agrupar(await tagsCubiertos(m, privadaId, ids));
  return { casas: porCasa.size, casasDisparejas: [...porCasa.values()].filter((ps) => casaDispareja(ps)).length };
}

const agrupar = (tags: TagCubierto[]): Map<string, (string | null)[]> => {
  const porCasa = new Map<string, (string | null)[]>();
  for (const t of tags) porCasa.set(t.unidadId, [...(porCasa.get(t.unidadId) ?? []), t.pagadoHasta]);
  return porCasa;
};

/**
 * Arranque de las casas (P-13 al activar el cobro por casa, P-14 al importar): cada casa con TAGs cubiertos toma el pagado más
 * reciente de ellos y se espeja. Con `conservarCobradas`, una casa que ya tiene una cuota vigente cobrada en Keyloop conserva
 * su pagado (Keyloop manda, como P-OPC-7 en los TAGs). `noBajan` (spec 047): las casas que pierden un TAG en esta importación; su pagado puede subir,
 * nunca bajar, porque quizá lo traía ese TAG. Quien llama ya bloqueó las casas (`bloquearUnidades`); aquí se
 * bloquean sus TAGs cubiertos por id.
 */
export async function inicializarCasas(m: EntityManager, privadaId: string, unidadIds: string[], usuarioId: string | null, conservarCobradas: boolean, noBajan: ReadonlySet<string> = new Set()): Promise<{ casas: number; casasDisparejas: number }> {
  if (unidadIds.length === 0) return { casas: 0, casasDisparejas: 0 };
  const cubiertos = await tagsCubiertos(m, privadaId, unidadIds, true);
  const porCasa = agrupar(cubiertos);
  const cobradas = new Set<string>(
    conservarCobradas
      ? ((await m.query(
          `SELECT DISTINCT r.unidad_id FROM ticket_renglones r JOIN tickets t ON t.id = r.ticket_id
           WHERE r.privada_id = $1 AND r.unidad_id = ANY ($2::uuid[]) AND r.tipo = 'cuota_unidad' AND t.estado = 'vigente'`,
          [privadaId, unidadIds],
        )) as { unidad_id: string }[]).map((f) => f.unidad_id)
      : [],
  );
  const ids: string[] = [];
  const pagados: (string | null)[] = [];
  const reanudadas: (string | null)[] = [];
  for (const [unidadId, ps] of porCasa) {
    if (cobradas.has(unidadId)) continue;
    const p = pagadoInicialCasa(ps);
    ids.push(unidadId);
    pagados.push(p === null ? null : `${p}-01`);
    // Spec 019: la casa toma también el periodo de reanudación más reciente de sus TAGs, para que el cambio de modalidad no lo borre.
    const r = pagadoInicialCasa(cubiertos.filter((t) => t.unidadId === unidadId).map((t) => t.reanudadoPeriodo));
    reanudadas.push(r === null ? null : `${r}-01`);
  }
  if (ids.length > 0) {
    await m.query(
      `UPDATE unidades u SET pagado_hasta = x.p, reanudada_periodo = x.r, actualizado_en = now(), actualizado_por = $3
       FROM (SELECT v.id, CASE WHEN n.no_baja THEN GREATEST(n.p, v.pagado_hasta) ELSE n.p END AS p, CASE WHEN n.no_baja THEN GREATEST(n.r, v.reanudada_periodo) ELSE n.r END AS r
             FROM unnest($1::uuid[], $2::date[], $5::date[], $6::boolean[]) AS n(id, p, r, no_baja) JOIN unidades v ON v.id = n.id) x
       WHERE u.id = x.id AND u.privada_id = $4 AND (u.pagado_hasta IS DISTINCT FROM x.p OR u.reanudada_periodo IS DISTINCT FROM x.r)`,
      [ids, pagados, usuarioId, privadaId, reanudadas, ids.map((id) => noBajan.has(id))],
    );
  }
  await espejarCasa(m, privadaId, unidadIds, usuarioId);
  return { casas: porCasa.size, casasDisparejas: [...porCasa.values()].filter((ps) => casaDispareja(ps)).length };
}
