import type { EntityManager } from 'typeorm';
import { ErrorApi } from '../../comun/error-api';
import type { ContextoSolicitud } from '../../db/contexto-solicitud';
import { modalidadBloqueada } from '../unidades/casa';
import type { BitacoraService } from '../bitacora/bitacora.service';

export type Nivel = 'colonia' | 'calle' | 'edificio' | 'unidad';

export const NO_ENCONTRADO = () => new ErrorApi(404, 'NO_ENCONTRADO', 'No se encontró lo que buscas.');
export const invalido = (campo: string, mensaje: string) => new ErrorApi(400, 'VALIDACION', 'Hay datos inválidos en la solicitud.', { campos: [{ campo, codigo: 'invalido', mensaje }] });

/** Quien escribe el catálogo lo toma antes que cualquier fila (spec 058): dos cambios al catálogo de una privada nunca se cruzan. */
export async function candadoDomicilios(m: EntityManager, privadaId: string): Promise<void> {
  await m.query("SELECT pg_advisory_xact_lock(hashtext('domicilios:' || $1::text))", [privadaId]);
}

export interface Ocupacion { unidadId: string; clave: string; residentes: number; tags: number; altasEnEspera: number }

/** De esas casas, las que no se pueden dar de baja: titular activo, TAG sin cancelar o alta (o pre-registro) vigente. */
export async function ocupadas(m: EntityManager, privadaId: string, ids?: readonly string[]): Promise<Ocupacion[]> {
  if (ids?.length === 0) return [];
  return m.query(
    `WITH uso AS (
       SELECT unidad_id AS id, 1 AS r, 0 AS g, 0 AS a FROM titulares WHERE privada_id = $1 AND estado = 'activo' AND unidad_id IS NOT NULL
       UNION ALL SELECT x.id, 0, 1, 0 FROM (
         SELECT g.id AS tag, g.unidad_id AS id FROM tags g WHERE g.privada_id = $1 AND g.estado_admin <> 'cancelado' AND g.unidad_id IS NOT NULL
         UNION SELECT g.id, t.unidad_id FROM tags g JOIN titulares t ON t.id = g.titular_id WHERE g.privada_id = $1 AND g.estado_admin <> 'cancelado' AND t.unidad_id IS NOT NULL) x
       UNION ALL SELECT unidad_id, 0, 0, 1 FROM altas_en_espera WHERE privada_id = $1 AND unidad_id IS NOT NULL AND titular_id IS NULL AND purgada_en IS NULL AND expira_en > now())
     SELECT u.id AS "unidadId", u.clave, sum(r)::int AS residentes, sum(g)::int AS tags, sum(a)::int AS "altasEnEspera"
     FROM uso JOIN unidades u ON u.id = uso.id WHERE u.privada_id = $1${ids ? ' AND u.id = ANY ($2::uuid[])' : ''} GROUP BY u.id, u.clave ORDER BY u.clave`,
    ids ? [privadaId, ids] : [privadaId],
  );
}

const suma = (xs: readonly Ocupacion[], k: 'residentes' | 'tags' | 'altasEnEspera') => xs.reduce((n, x) => n + x[k], 0);
export const CON_RESIDENTES = (casas: Ocupacion[]) =>
  new ErrorApi(409, 'DOMICILIO_CON_RESIDENTES', casas.length === 1 ? `${casas[0].clave} está ocupado: no se dio de baja nada.` : `${casas.length} domicilios están ocupados: no se dio de baja nada.`, {
    detalles: { domicilios: casas.length, residentes: suma(casas, 'residentes'), tags: suma(casas, 'tags'), altasEnEspera: suma(casas, 'altasEnEspera'), casas: casas.slice(0, 1000) },
  });

export type Vacios = Record<'calles' | 'edificios' | 'domicilios', number>;

/** Una calle con casas, para quien no manda `incluirVacios` (la pantalla Calles, spec 004). */
export const CALLE_CON_UNIDADES = (unidades: number) => new ErrorApi(409, 'CALLE_CON_UNIDADES', `La calle tiene ${unidades} unidades: no se puede eliminar.`, { detalles: { unidades } });
const CON_VACIOS = (v: Vacios) => new ErrorApi(409, 'DOMICILIO_CON_VACIOS', 'Tiene domicilios vacíos adentro: confirma si también se dan de baja.', { detalles: v });

const TABLA = { colonia: 'colonias', calle: 'calles', edificio: 'edificios', unidad: 'unidades' } as const;
const DATOS = { colonia: 'nombre', calle: 'id, nombre, clave_corta AS "claveCorta"', edificio: 'nombre', unidad: 'clave' } as const;

/**
 * Baja de un nivel con lo que tiene adentro (spec 058, E4), todo o nada. Con alguien adentro, 409 `DOMICILIO_CON_RESIDENTES`; con algo vacío adentro y sin
 * `incluirVacios`, 409 `DOMICILIO_CON_VACIOS`. Una calle sin `incluirVacios` en el cuerpo responde como en la spec 004. Una casa que ya está en baja se ignora
 * (se puede reintentar); en los demás niveles es 404. Orden: candado del catálogo → privada → colonia → calles → edificios → casas, cada grupo por id. Las
 * casas van FOR UPDATE: un alta en curso (FOR SHARE) termina antes y aquí se cuenta, o espera y ya no encuentra la casa.
 */
export async function darDeBaja(m: EntityManager, bitacora: BitacoraService, contexto: ContextoSolicitud, nivel: Nivel, ids: readonly string[], incluirVacios?: boolean): Promise<Vacios> {
  const s = contexto.sesion();
  const privadaId = s.privadaActivaId as string;
  await candadoDomicilios(m, privadaId);
  await modalidadBloqueada(m, privadaId);
  const bloquear = async (n: Nivel, columna: string, valores: readonly string[]): Promise<string[]> =>
    valores.length ? ((await m.query(`SELECT id FROM ${TABLA[n]} WHERE privada_id = $1 AND ${columna} = ANY ($2::uuid[]) AND estado = 'activa' ORDER BY id FOR UPDATE`, [privadaId, valores])) as { id: string }[]).map((x) => x.id) : [];
  const suyos = (n: Nivel) => bloquear(n, 'id', nivel === n ? ids : []);
  const colonias = await suyos('colonia');
  const calles = nivel === 'colonia' ? await bloquear('calle', 'colonia_id', colonias) : await suyos('calle');
  const edificios = nivel === 'edificio' ? await suyos('edificio') : await bloquear('edificio', 'calle_id', calles);
  const casas = nivel === 'unidad' ? await suyos('unidad') : nivel === 'edificio' ? await bloquear('unidad', 'edificio_id', edificios) : await bloquear('unidad', 'calle_id', calles);
  const niveles = { colonia: colonias, calle: calles, edificio: edificios, unidad: casas };
  if (nivel !== 'unidad' && niveles[nivel].length < ids.length) throw NO_ENCONTRADO();
  const vacios: Vacios = { calles: nivel === 'colonia' ? calles.length : 0, edificios: nivel === 'edificio' ? 0 : edificios.length, domicilios: nivel === 'unidad' ? 0 : casas.length };
  const comoAntes = nivel === 'calle' && incluirVacios === undefined;
  if (comoAntes && casas.length > 0) throw CALLE_CON_UNIDADES(casas.length);
  const conGente = await ocupadas(m, privadaId, casas);
  if (conGente.length) throw CON_RESIDENTES(conGente);
  if (!comoAntes && !incluirVacios && vacios.calles + vacios.edificios + vacios.domicilios > 0) throw CON_VACIOS(vacios);
  for (const n of ['unidad', 'edificio', 'calle', 'colonia'] as const) await marcarBaja(m, bitacora, contexto, n, niveles[n]);
  return vacios;
}

/** Con las filas ya bloqueadas y revisadas. Lo pagado y la suspensión de una casa se quedan en ella: si se reactiva, regresan. */
export async function marcarBaja(m: EntityManager, bitacora: BitacoraService, contexto: ContextoSolicitud, nivel: Nivel, ids: readonly string[], despues: object = {}): Promise<void> {
  if (!ids.length) return;
  const s = contexto.sesion();
  const [filas]: [{ _id: string }[], number] = await m.query(
    `UPDATE ${TABLA[nivel]} SET estado = 'baja', actualizado_en = now(), actualizado_por = $2 WHERE id = ANY ($1::uuid[]) AND estado = 'activa' RETURNING id AS _id, ${DATOS[nivel]}`, [ids, s.usuarioId],
  );
  await bitacora.registrarVarios(filas.map(({ _id, ...antes }) => ({ entidad: nivel, entidadId: _id, privadaId: s.privadaActivaId, accion: 'baja', antes: { ...antes, estado: 'activa' }, despues: { ...despues, estado: 'baja' } })));
}

/**
 * Guarda la clave y la búsqueda nuevas de varias casas ya bloqueadas. El único de claves se revisa fila por fila: si una toma la clave que otra del mismo
 * grupo está dejando, primero se sueltan todas. Una casa en baja conserva su fecha: si hay dos iguales, se reactiva la que se dio de baja al último.
 */
export async function reescribirCasas(m: EntityManager, casas: readonly { id: string; edificio: string | null; antes: string; clave: string; busqueda: string }[], usuarioId: string): Promise<void> {
  if (!casas.length) return;
  const cambian = casas.filter((c) => c.antes !== c.clave);
  const dejan = new Set(cambian.map((c) => c.antes));
  if (cambian.some((c) => dejan.has(c.clave))) await m.query("UPDATE unidades SET clave = '~' || id WHERE id = ANY ($1::uuid[])", [cambian.map((c) => c.id)]);
  await m.query(
    `UPDATE unidades u SET clave = n.clave, busqueda = n.busqueda, edificio = n.edificio,
       actualizado_en = CASE u.estado WHEN 'activa' THEN now() ELSE u.actualizado_en END, actualizado_por = CASE u.estado WHEN 'activa' THEN $5::uuid ELSE u.actualizado_por END
     FROM unnest($1::uuid[], $2::text[], $3::text[], $4::text[]) AS n (id, clave, busqueda, edificio) WHERE u.id = n.id`,
    [casas.map((c) => c.id), casas.map((c) => c.clave), casas.map((c) => c.busqueda), casas.map((c) => c.edificio), usuarioId],
  );
}
