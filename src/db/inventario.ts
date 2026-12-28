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

/** Un generado por el inventario base (spec 049) que sigue Libre y nunca se ha entregado: nadie ha confirmado que esté en la caja. `i`: alias de `inventario_tags`. */
export const GENERADO_SIN_USAR = (i: string): string =>
  `(${i}.origen = 'generado' AND ${i}.estado = 'libre' AND NOT EXISTS (SELECT 1 FROM tags ya WHERE ya.privada_id = ${i}.privada_id AND ya.numero = ${i}.numero))`;

/**
 * Cómo está un rango antes de agregarlo: los números ya registrados, en orden (los retirados no cuentan: se pueden volver a agregar), y los que tiene
 * alguien sin estar en el inventario, que se registran en uso y no Libres.
 */
export async function rangoEnInventario(m: EntityManager, privadaId: string, primero: string, ultimo: string): Promise<{ registrados: string[]; generados: string[]; enUsoSinRegistrar: string[] }> {
  const filas: { numero: string; registrado: boolean; generado: boolean }[] = await m.query(
    `SELECT coalesce(i.numero, g.numero) AS numero, i.numero IS NOT NULL AS registrado, coalesce(i.generado, false) AS generado
     FROM (SELECT numero, ${GENERADO_SIN_USAR('inventario_tags')} AS generado FROM inventario_tags WHERE privada_id = $1 AND numero BETWEEN $2 AND $3 AND estado <> 'retirado') i
     FULL JOIN (SELECT numero FROM tags WHERE privada_id = $1 AND numero BETWEEN $2 AND $3 AND asignacion_actual) g ON g.numero = i.numero ORDER BY 1`,
    [privadaId, primero, ultimo],
  );
  const son = (cual: (f: { registrado: boolean; generado: boolean }) => boolean) => filas.filter(cual).map((f) => f.numero);
  return { registrados: son((f) => f.registrado && !f.generado), generados: son((f) => f.generado), enUsoSinRegistrar: son((f) => !f.registrado) };
}

/**
 * Agrega un bloque: sus números nuevos nacen Libres. Con `candadoInventario` ya tomado. `revisar` recibe cuántos son nuevos antes de escribir y
 * lanza si no conviene seguir. Si alguien tiene un número del rango que faltaba en el inventario (lo vendió la versión anterior de la API
 * durante el despliegue), aquí queda registrado como entregado, aunque sea el único del bloque.
 * Los que generó un inventario base y siguen sin usarse (spec 049) pasan a ser de este bloque sin cambiar de estado: ya están en la caja, y deshacer el
 * inventario base no debe quitarlos. Cuentan en `agregados`.
 */
export async function registrarBloque(
  m: EntityManager, b: { empresaId: string; privadaId: string; usuarioId: string | null; primero: string; cantidad: number; llave: string }, revisar: (nuevos: number, enUsoSinRegistrar: number, generados: number) => void = () => undefined,
): Promise<{ id: string; agregados: number; generados: number }> {
  const ultimo = ultimoDelBloque(b.primero, b.cantidad);
  if (!ultimo) throw new RangeError('el bloque pasa de 99999999');
  await m.query('SELECT 1 FROM inventario_tags WHERE privada_id = $1 AND numero BETWEEN $2 AND $3 ORDER BY numero FOR UPDATE', [b.privadaId, b.primero, ultimo]);
  const { registrados, generados, enUsoSinRegistrar } = await rangoEnInventario(m, b.privadaId, b.primero, ultimo);
  const agregados = b.cantidad - registrados.length - enUsoSinRegistrar.length;
  revisar(agregados - generados.length, enUsoSinRegistrar.length, generados.length);
  await m.query(
    `INSERT INTO inventario_tags (empresa_id, privada_id, numero, estado, estado_desde, origen)
     SELECT empresa_id, privada_id, numero, 'entregado', creado_en, 'existente' FROM tags WHERE privada_id = $1 AND numero BETWEEN $2 AND $3 AND asignacion_actual ORDER BY numero
     ON CONFLICT (privada_id, numero) DO UPDATE SET estado = 'entregado', estado_desde = EXCLUDED.estado_desde WHERE inventario_tags.estado = 'retirado'`,
    [b.privadaId, b.primero, ultimo],
  );
  const [{ id }]: { id: string }[] = await m.query(
    'INSERT INTO inventario_bloques (empresa_id, privada_id, primero, ultimo, agregados, generados, idempotency_key, creado_por) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id',
    [b.empresaId, b.privadaId, b.primero, ultimo, agregados, generados.length, b.llave, b.usuarioId],
  );
  if (generados.length > 0) {
    await m.query(
      `WITH de AS (SELECT id, bloque_id FROM inventario_tags WHERE privada_id = $1 AND numero = ANY($2::text[])),
         pasan AS (UPDATE inventario_tags i SET origen = 'bloque', bloque_id = $3, actualizado_en = now(), actualizado_por = $4 FROM de WHERE i.id = de.id RETURNING de.bloque_id AS base)
       UPDATE inventario_bloques b SET pasados = b.pasados + p.n, actualizado_en = now(), actualizado_por = $4 FROM (SELECT base, count(*)::int AS n FROM pasan GROUP BY 1) p WHERE b.id = p.base`,
      [b.privadaId, generados, id, b.usuarioId],
    );
  }
  await m.query(
    `INSERT INTO inventario_tags (empresa_id, privada_id, numero, estado, origen, bloque_id, creado_por)
     SELECT $1, $2, lpad(n::text, 8, '0'), 'libre', 'bloque', $3, $4 FROM generate_series($5::int, $6::int) AS n ORDER BY n
     ON CONFLICT (privada_id, numero) DO UPDATE SET estado = 'libre', origen = 'bloque', bloque_id = EXCLUDED.bloque_id, estado_desde = now(), actualizado_en = now(), actualizado_por = EXCLUDED.creado_por
     WHERE inventario_tags.estado = 'retirado'`,
    [b.empresaId, b.privadaId, id, b.usuarioId, Number(b.primero), Number(ultimo)],
  );
  return { id, agregados, generados: generados.length };
}

// --- inventario base (spec 049) ---

/** Un inventario base a la vez en toda la empresa, para que dos privadas no generen el mismo número. Va antes que `candadoInventario`. */
export const candadoBase = (m: EntityManager, empresaId: string): Promise<unknown> => m.query("SELECT pg_advisory_xact_lock(hashtext('inventario-base:' || $1::text))", [empresaId]);

const enteros = async (m: EntityManager, sql: string, params: unknown[]): Promise<number[]> => ((await m.query(sql, params)) as { n: number }[]).map((f) => f.n);

/**
 * Los números de la privada en cualquier estado, también los que tiene alguien y faltan en el inventario. Los retirados al deshacer no:
 * se pueden volver a crear. `ultimo` no cuenta los generados: así, volver a crear el inventario base propone el mismo tramo en vez de alargarlo.
 */
export async function numerosDePrivada(m: EntityManager, privadaId: string): Promise<{ registrados: number[]; ultimo: number | null }> {
  const filas: { n: number; generado: boolean }[] = await m.query(
    `SELECT numero::int AS n, origen = 'generado' AS generado FROM inventario_tags WHERE privada_id = $1 AND estado <> 'retirado'
     UNION ALL
     SELECT numero::int, false FROM tags g WHERE privada_id = $1 AND asignacion_actual AND NOT EXISTS (SELECT 1 FROM inventario_tags i WHERE i.privada_id = $1 AND i.numero = g.numero AND i.estado <> 'retirado')`,
    [privadaId],
  );
  return { registrados: filas.map((f) => f.n), ultimo: filas.reduce<number | null>((max, f) => (f.generado || (max !== null && f.n <= max) ? max : f.n), null) };
}

/** Los números de las demás privadas de la empresa, en cualquier estado menos retirado, dentro de ese rango. */
export async function numerosDeOtras(m: EntityManager, privadaId: string, desde: number, hasta: number): Promise<Set<number>> {
  const rango = [privadaId, String(desde).padStart(8, '0'), String(hasta).padStart(8, '0')];
  return new Set(await enteros(
    m, `SELECT numero::int AS n FROM inventario_tags WHERE privada_id <> $1 AND numero BETWEEN $2 AND $3 AND estado <> 'retirado'
        UNION SELECT numero::int FROM tags WHERE privada_id <> $1 AND numero BETWEEN $2 AND $3 AND asignacion_actual`, rango,
  ));
}

/**
 * Crea el inventario base: `numeros` (de `planearBase`, con `candadoBase` y `candadoInventario` ya tomados) nacen Libres y de origen `generado`, en un solo
 * bloque de tipo `base`. Los que tiene alguien y faltaban en el inventario quedan como entregados, igual que en `registrarBloque`.
 */
export async function registrarBase(
  m: EntityManager, b: { empresaId: string; privadaId: string; usuarioId: string; llave: string; rellenados: number }, numeros: readonly number[],
): Promise<string> {
  await m.query(
    `INSERT INTO inventario_tags (empresa_id, privada_id, numero, estado, estado_desde, origen)
     SELECT empresa_id, privada_id, numero, 'entregado', creado_en, 'existente' FROM tags WHERE privada_id = $1 AND asignacion_actual ORDER BY numero
     ON CONFLICT (privada_id, numero) DO UPDATE SET estado = 'entregado', estado_desde = EXCLUDED.estado_desde WHERE inventario_tags.estado = 'retirado'`,
    [b.privadaId],
  );
  const [{ id }]: { id: string }[] = await m.query(
    `INSERT INTO inventario_bloques (empresa_id, privada_id, primero, ultimo, agregados, rellenados, tipo, idempotency_key, creado_por)
     SELECT $1, $2, lpad(min(n)::text, 8, '0'), lpad(max(n)::text, 8, '0'), count(*), $3, 'base', $4, $5 FROM unnest($6::int[]) AS n RETURNING id`,
    [b.empresaId, b.privadaId, b.rellenados, b.llave, b.usuarioId, numeros],
  );
  const filas: unknown[] = await m.query(
    `INSERT INTO inventario_tags (empresa_id, privada_id, numero, estado, origen, bloque_id, creado_por)
     SELECT $1, $2, lpad(n::text, 8, '0'), 'libre', 'generado', $3, $4 FROM unnest($5::int[]) AS n ORDER BY n
     ON CONFLICT (privada_id, numero) DO UPDATE SET estado = 'libre', origen = 'generado', bloque_id = EXCLUDED.bloque_id, estado_desde = now(), actualizado_en = now(), actualizado_por = EXCLUDED.creado_por
     WHERE inventario_tags.estado = 'retirado' RETURNING 1`,
    [b.empresaId, b.privadaId, id, b.usuarioId, numeros],
  );
  if (filas.length !== numeros.length) throw new Error(`Inventario base: se crearon ${filas.length} de ${numeros.length}`);
  return id;
}
