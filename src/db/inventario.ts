import type { EntityManager } from 'typeorm';
import { type EstadoInventario, type MotivoBloqueo, ultimoDelBloque } from '../core/inventario';

/**
 * SQL del inventario de TAGs (spec 041), con el `EntityManager` de la petición (contexto RLS).
 * Orden de candados: el inventario va siempre al final, después de los TAGs, y todos sus números en una sola sentencia ordenada por número: dos
 * cajas con los mismos números en otro orden no se cruzan. Quien inserta números (bloques e importación) toma antes `candadoInventario`.
 * Invariante: un número `entregado` tiene una asignación actual en `tags`; uno libre o bloqueado, no.
 */

export const candadoInventario = (m: EntityManager, privadaId: string): Promise<unknown> => m.query("SELECT pg_advisory_xact_lock(hashtext('inventario:' || $1::text))", [privadaId]);

/** FOR UPDATE de los números que estén en el inventario. Lo que se lea después ya ve lo que hizo la otra caja. */
export async function bloquearNumeros(m: EntityManager, privadaId: string, numeros: readonly string[]): Promise<void> {
  if (numeros.length > 0) await m.query('SELECT 1 FROM inventario_tags WHERE privada_id = $1 AND numero = ANY ($2) ORDER BY numero FOR UPDATE', [privadaId, numeros]);
}

/** Un número con lo que hay de él: el inventario, su asignación actual y quién lo tiene o lo tuvo. */
export interface SituacionNumero {
  numero: string;
  inventario: EstadoInventario | null;
  motivoBloqueo: MotivoBloqueo | null;
  /** La asignación actual; nula si el número no tiene (nunca se entregó, se devolvió o se bloqueó). */
  tagId: string | null;
  asignacion: string | null;
  titularId: string | null;
  titular: string | null;
}

type FilaSituacion = Omit<SituacionNumero, 'inventario' | 'motivoBloqueo'> & { deInventario: boolean; inventario: EstadoInventario; motivoBloqueo: MotivoBloqueo | null };

/**
 * En el orden en que se piden. Cada tabla se busca por los números y se juntan aquí, no en SQL: recién llenada la base (la segunda importación del
 * arranque) Postgres no tiene estadísticas, cree que hay una fila y une los números comparándolos todos contra todos. En una sola sentencia, para que el
 * inventario y las asignaciones sean del mismo instante.
 */
export async function situacionDe(m: EntityManager, privadaId: string, numeros: readonly string[]): Promise<SituacionNumero[]> {
  if (numeros.length === 0) return [];
  const filas: FilaSituacion[] = await m.query(
    `SELECT true AS "deInventario", i.numero, i.estado AS inventario, i.motivo_bloqueo AS "motivoBloqueo", NULL::uuid AS "tagId", NULL AS asignacion, NULL::uuid AS "titularId", NULL AS titular
     FROM inventario_tags i WHERE i.privada_id = $1 AND i.numero = ANY ($2::bpchar[])
     UNION ALL
     SELECT false, g.numero, NULL, NULL, g.id, g.estado_admin, g.titular_id, t.nombre
     FROM tags g LEFT JOIN titulares t ON t.id = g.titular_id WHERE g.privada_id = $1 AND g.numero = ANY ($2::bpchar[]) AND g.asignacion_actual`,
    [privadaId, numeros],
  );
  const inventario = new Map(filas.filter((f) => f.deInventario).map((f) => [f.numero, f]));
  const asignacion = new Map(filas.filter((f) => !f.deInventario).map((f) => [f.numero, f]));
  return numeros.map((numero) => {
    const [i, g] = [inventario.get(numero), asignacion.get(numero)];
    return { numero, inventario: i?.inventario ?? null, motivoBloqueo: i?.motivoBloqueo ?? null, tagId: g?.tagId ?? null, asignacion: g?.asignacion ?? null, titularId: g?.titularId ?? null, titular: g?.titular ?? null };
  });
}

/** El número Libre se entrega: se llama junto con el INSERT de su TAG, con el número ya bloqueado y revisado. */
export async function entregarNumero(m: EntityManager, privadaId: string, numero: string, usuarioId: string | null): Promise<void> {
  const [, n]: [unknown, number] = await m.query(
    "UPDATE inventario_tags SET estado = 'entregado', estado_desde = now(), actualizado_en = now(), actualizado_por = $3 WHERE privada_id = $1 AND numero = $2 AND estado = 'libre'",
    [privadaId, numero, usuarioId],
  );
  if (n !== 1) throw new Error(`El TAG ${numero} no estaba libre al entregarlo`);
}

/** Cambia el estado de un número ya bloqueado. */
export async function cambiarNumero(m: EntityManager, privadaId: string, numero: string, estado: EstadoInventario, motivo: MotivoBloqueo | null, usuarioId: string | null): Promise<void> {
  await m.query(
    'UPDATE inventario_tags SET estado = $3, motivo_bloqueo = $4, estado_desde = now(), actualizado_en = now(), actualizado_por = $5 WHERE privada_id = $1 AND numero = $2',
    [privadaId, numero, estado, motivo, usuarioId],
  );
}

/** Una asignación cancelada deja de ser la actual del número: sus tickets, su pagado hasta y su bitácora se quedan con ella. */
export async function soltarAsignacion(m: EntityManager, tagId: string, usuarioId: string | null): Promise<void> {
  await m.query("UPDATE tags SET asignacion_actual = false, actualizado_en = now(), actualizado_por = $2 WHERE id = $1 AND asignacion_actual AND estado_admin = 'cancelado'", [tagId, usuarioId]);
}

export interface AsignacionSoltada {
  id: string;
  numero: string;
  /** Como estaba antes de soltarla. */
  estadoAdmin: string;
  motivoEstado: string | null;
  pagadoHasta: string | null;
}

/**
 * Spec 047: suelta de una vez las asignaciones que una importación pasa a otra persona, antes de crear las nuevas (dos personas pueden intercambiar sus
 * TAGs). Lo demás de cada una (pagado hasta, suspensión, vehículo, tickets) se queda con quien la tenía; el número sigue `entregado`. Con los TAGs y los
 * números ya bloqueados.
 */
export async function soltarParaMover(m: EntityManager, privadaId: string, tagIds: readonly string[], usuarioId: string): Promise<AsignacionSoltada[]> {
  if (tagIds.length === 0) return [];
  const [filas]: [AsignacionSoltada[], number] = await m.query(
    `UPDATE tags g SET asignacion_actual = false, estado_admin = 'cancelado', motivo_estado = CASE WHEN g.estado_admin = 'cancelado' THEN g.motivo_estado ELSE 'cambio de titular' END,
       actualizado_en = now(), actualizado_por = $3
     FROM tags viejo WHERE viejo.id = g.id AND g.privada_id = $1 AND g.id = ANY ($2::uuid[]) AND g.asignacion_actual
     RETURNING g.id, g.numero, viejo.estado_admin AS "estadoAdmin", viejo.motivo_estado AS "motivoEstado", to_char(viejo.pagado_hasta, 'YYYY-MM') AS "pagadoHasta"`,
    [privadaId, tagIds, usuarioId],
  );
  if (filas.length !== tagIds.length) throw new Error(`Se soltaron ${filas.length} TAGs de ${tagIds.length}`);
  return filas;
}

/**
 * Los números de una importación quedan entregados sin exigir que estén registrados o Libres; uno bloqueado no se entrega nunca (quien llama ya lo
 * dejó fuera). Con `candadoInventario`, los TAGs que ya existen y los números bloqueados (`bloquearNumeros`), y antes de insertar los nuevos.
 */
export async function registrarImportados(m: EntityManager, b: { empresaId: string; privadaId: string; usuarioId: string }, numeros: readonly string[]): Promise<void> {
  if (numeros.length === 0) return;
  await m.query(
    `INSERT INTO inventario_tags (empresa_id, privada_id, numero, estado, origen, creado_por)
     SELECT $1, $2, n, 'entregado', 'importacion', $3 FROM unnest($4::text[]) AS n ORDER BY n
     ON CONFLICT (privada_id, numero) DO UPDATE SET estado = 'entregado', estado_desde = now(), actualizado_en = now(), actualizado_por = EXCLUDED.creado_por
     WHERE inventario_tags.estado IN ('libre', 'retirado')`,
    [b.empresaId, b.privadaId, b.usuarioId, numeros],
  );
}

/** Semillas: un TAG insertado sin pasar por la caja queda entregado, esté o no su número en el inventario. */
export async function registrarNumeroDeSemilla(m: EntityManager, b: { empresaId: string; privadaId: string; numero: string }): Promise<void> {
  await m.query(
    `INSERT INTO inventario_tags (empresa_id, privada_id, numero, estado, origen) VALUES ($1, $2, $3, 'entregado', 'existente')
     ON CONFLICT (privada_id, numero) DO UPDATE SET estado = 'entregado', motivo_bloqueo = NULL, estado_desde = now()`,
    [b.empresaId, b.privadaId, b.numero],
  );
}

/**
 * Cómo está un rango antes de agregarlo: los números ya registrados, en orden (los retirados no cuentan: se pueden volver a agregar), y los que tiene
 * alguien sin estar en el inventario, que se registran en uso y no Libres.
 */
export async function rangoEnInventario(m: EntityManager, privadaId: string, primero: string, ultimo: string): Promise<{ registrados: string[]; enUsoSinRegistrar: string[] }> {
  const filas: { numero: string; registrado: boolean }[] = await m.query(
    `SELECT coalesce(i.numero, g.numero) AS numero, i.numero IS NOT NULL AS registrado
     FROM (SELECT numero FROM inventario_tags WHERE privada_id = $1 AND numero BETWEEN $2 AND $3 AND estado <> 'retirado') i
     FULL JOIN (SELECT numero FROM tags WHERE privada_id = $1 AND numero BETWEEN $2 AND $3 AND asignacion_actual) g ON g.numero = i.numero ORDER BY 1`,
    [privadaId, primero, ultimo],
  );
  return { registrados: filas.filter((f) => f.registrado).map((f) => f.numero), enUsoSinRegistrar: filas.filter((f) => !f.registrado).map((f) => f.numero) };
}

/**
 * Agrega un bloque: sus números nuevos nacen Libres. Con `candadoInventario` ya tomado. `revisar` recibe cuántos son nuevos antes de escribir y
 * lanza si no conviene seguir. Si alguien tiene un número del rango que faltaba en el inventario (lo vendió la versión anterior de la API
 * durante el despliegue), aquí queda registrado como entregado, aunque sea el único del bloque.
 */
export async function registrarBloque(
  m: EntityManager, b: { empresaId: string; privadaId: string; usuarioId: string | null; primero: string; cantidad: number; llave: string }, revisar: (nuevos: number, enUsoSinRegistrar: number) => void = () => undefined,
): Promise<{ id: string; agregados: number }> {
  const ultimo = ultimoDelBloque(b.primero, b.cantidad);
  if (!ultimo) throw new RangeError('el bloque pasa de 99999999');
  await m.query('SELECT 1 FROM inventario_tags WHERE privada_id = $1 AND numero BETWEEN $2 AND $3 ORDER BY numero FOR UPDATE', [b.privadaId, b.primero, ultimo]);
  const { registrados, enUsoSinRegistrar } = await rangoEnInventario(m, b.privadaId, b.primero, ultimo);
  const agregados = b.cantidad - registrados.length - enUsoSinRegistrar.length;
  revisar(agregados, enUsoSinRegistrar.length);
  await m.query(
    `INSERT INTO inventario_tags (empresa_id, privada_id, numero, estado, estado_desde, origen)
     SELECT empresa_id, privada_id, numero, 'entregado', creado_en, 'existente' FROM tags WHERE privada_id = $1 AND numero BETWEEN $2 AND $3 AND asignacion_actual ORDER BY numero
     ON CONFLICT (privada_id, numero) DO UPDATE SET estado = 'entregado', estado_desde = EXCLUDED.estado_desde WHERE inventario_tags.estado = 'retirado'`,
    [b.privadaId, b.primero, ultimo],
  );
  const [{ id }]: { id: string }[] = await m.query(
    'INSERT INTO inventario_bloques (empresa_id, privada_id, primero, ultimo, agregados, idempotency_key, creado_por) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id',
    [b.empresaId, b.privadaId, b.primero, ultimo, agregados, b.llave, b.usuarioId],
  );
  await m.query(
    `INSERT INTO inventario_tags (empresa_id, privada_id, numero, estado, origen, bloque_id, creado_por)
     SELECT $1, $2, lpad(n::text, 8, '0'), 'libre', 'bloque', $3, $4 FROM generate_series($5::int, $6::int) AS n ORDER BY n
     ON CONFLICT (privada_id, numero) DO UPDATE SET estado = 'libre', origen = 'bloque', bloque_id = EXCLUDED.bloque_id, estado_desde = now(), actualizado_en = now(), actualizado_por = EXCLUDED.creado_por
     WHERE inventario_tags.estado = 'retirado'`,
    [b.empresaId, b.privadaId, id, b.usuarioId, Number(b.primero), Number(ultimo)],
  );
  return { id, agregados };
}
