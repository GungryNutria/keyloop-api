import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Se revierte la spec 027 (decisión del Chief del 2026-12-22): se levanta toda suspensión automática «sin pagos», la de la migración
 * `1797277900000-suspension-sin-pagos` y la que dejó el código de la 027 desde el release (venta sin mes, importación sin fecha, alta,
 * conversión, cambio de casa, reactivación, devoluciones). Escrita a mano.
 *
 * Criterio (TAG o casa), todo a la vez:
 * - sigue suspendido (`suspendido_desde` / `suspendida_desde` no nulo) y sin ningún pago (`pagado_hasta` nulo);
 * - su última entrada `suspender`/`reanudar` de la bitácora es un `suspender` automático: `despues.automatica = true` o el motivo
 *   «Suspensión automática: sin pagos registrados» (así las escribieron la migración y `suspenderSinPagos`/`suspenderCasasSinPagos`).
 * Una suspensión manual (019, solicitud aprobada) nunca cumple: su entrada no es automática y `tieneAdeudo` no deja suspender con P nulo.
 * Lo que ya tiene pagos tampoco (`pagado_hasta` no nulo).
 *
 * Casas primero: la casa y, como `espejarCasa`, sus TAGs cubiertos (en una privada por casa). Después los TAGs por su cuenta; uno que
 * cubre una casa que sigue suspendida no se toca (su estado es el de la casa). Cada cambio deja su `reanudar` con `autor_sistema =
 * 'migracion'` (la bitácora es de solo inserción). Idempotente: después de correr, la última entrada es un `reanudar`.
 *
 * Candados en el orden global (privada → titular → casa → TAGs, por id) antes de escribir; los UPDATE vuelven a revisar el criterio.
 * Como `fin-sacado` y la 027, el dueño lee y escribe con RLS sin FORCE y lo restituye al final.
 */
const TABLAS_RLS = ['privadas', 'titulares', 'tags', 'unidades', 'bitacora'];
/** Copiado de la 027 (`MOTIVO_SUSPENSION_AUTOMATICA`): una migración aplicada no cambia con el código. */
const MOTIVO_AUTOMATICA = 'Suspensión automática: sin pagos registrados';
const MOTIVO = 'Se revierte la suspensión automática (sin pagos)';

/** Las entidades (`tag`/`unidad`) cuya última entrada `suspender`/`reanudar` es un `suspender` automático. $1: entidad, $2: ids. */
const ULTIMA_AUTOMATICA = `SELECT u.entidad_id FROM (
    SELECT DISTINCT ON (b.entidad_id) b.entidad_id, b.accion, b.motivo, b.despues
    FROM bitacora b WHERE b.entidad = $1 AND b.entidad_id = ANY ($2::text[]) AND b.accion IN ('suspender', 'reanudar')
    ORDER BY b.entidad_id, b.en DESC, b.id DESC
  ) u
  WHERE u.accion = 'suspender' AND (u.despues->>'automatica' = 'true' OR u.motivo = '${MOTIVO_AUTOMATICA}')`;

/** TAGs cubiertos por las casas `$2` (como `CUBIERTOS` de `unidades/casa.ts`), solo en privadas por casa. */
const CUBIERTOS = `SELECT g.id, t.unidad_id FROM tags g JOIN titulares t ON t.id = g.titular_id JOIN privadas p ON p.id = g.privada_id
  WHERE t.unidad_id = ANY ($1::uuid[]) AND t.privada_id = g.privada_id AND t.tipo = 'residente' AND t.estado = 'activo'
    AND g.estado_admin <> 'cancelado' AND NOT g.sin_cobro AND p.modalidad_cobro = 'por_unidad'`;

const ids = (filas: { id: string }[]): string[] => filas.map((f) => f.id);

export class RevertirSuspensionSinPagos1797278000000 implements MigrationInterface {
  name = 'RevertirSuspensionSinPagos1797278000000';

  public async up(q: QueryRunner): Promise<void> {
    for (const t of TABLAS_RLS) await q.query(`ALTER TABLE ${t} NO FORCE ROW LEVEL SECURITY`);

    // 1. Candidatos (sin candado): suspendidos sin pagos cuya última entrada es la automática.
    const casasSusp = ids(await q.query('SELECT id FROM unidades WHERE suspendida_desde IS NOT NULL AND pagado_hasta IS NULL ORDER BY id'));
    const casas = casasSusp.length ? ((await q.query(ULTIMA_AUTOMATICA, ['unidad', casasSusp])) as { entidad_id: string }[]).map((f) => f.entidad_id) : [];
    const tagsSusp = ids(await q.query('SELECT id FROM tags WHERE suspendido_desde IS NOT NULL AND pagado_hasta IS NULL ORDER BY id'));
    const tagsAuto = tagsSusp.length ? ((await q.query(ULTIMA_AUTOMATICA, ['tag', tagsSusp])) as { entidad_id: string }[]).map((f) => f.entidad_id) : [];
    const cubiertos = casas.length ? ids(await q.query(CUBIERTOS, [casas])) : [];
    const tags = [...new Set([...tagsAuto, ...cubiertos])];

    if (casas.length || tags.length) {
      // 2. Candados en el orden global. La privada FOR SHARE (como cobro e importación), el titular FOR SHARE, la casa y los TAGs FOR UPDATE.
      await q.query(
        `SELECT id FROM privadas WHERE id IN (SELECT privada_id FROM unidades WHERE id = ANY ($1::uuid[]) UNION SELECT privada_id FROM tags WHERE id = ANY ($2::uuid[]))
         ORDER BY id FOR SHARE`,
        [casas, tags],
      );
      await q.query('SELECT id FROM titulares WHERE id IN (SELECT titular_id FROM tags WHERE id = ANY ($1::uuid[])) ORDER BY id FOR SHARE', [tags]);
      await q.query('SELECT id FROM unidades WHERE id = ANY ($1::uuid[]) ORDER BY id FOR UPDATE', [casas]);
      await q.query('SELECT id FROM tags WHERE id = ANY ($1::uuid[]) ORDER BY id FOR UPDATE', [tags]);
    }

    // 3. Casas: la unidad y sus TAGs cubiertos (el espejo: el TAG cubierto toma la suspensión de su casa, que queda nula).
    if (casas.length) {
      await q.query(
        `WITH cambiadas AS (
           UPDATE unidades u SET suspendida_desde = NULL, actualizado_en = now() FROM unidades vieja
           WHERE u.id = ANY ($1::uuid[]) AND vieja.id = u.id AND u.suspendida_desde IS NOT NULL AND u.pagado_hasta IS NULL
           RETURNING u.id, u.empresa_id, u.privada_id, u.clave, vieja.suspendida_desde AS desde
         )
         INSERT INTO bitacora (empresa_id, privada_id, usuario_id, autor_sistema, entidad, entidad_id, accion, antes, despues, motivo)
         SELECT empresa_id, privada_id, NULL::uuid, 'migracion', 'unidad', id::text, 'reanudar',
           jsonb_build_object('suspendidaDesde', to_char(desde, 'YYYY-MM'), 'pagadoHasta', NULL),
           jsonb_build_object('suspendidaDesde', NULL, 'pagadoHasta', NULL, 'automatica', true), $2
         FROM cambiadas ORDER BY id`,
        [casas, MOTIVO],
      );
      await q.query(
        `WITH espejo AS (
           UPDATE tags g SET suspendido_desde = NULL, actualizado_en = now() FROM (${CUBIERTOS}) c, unidades u, tags viejo
           WHERE g.id = c.id AND u.id = c.unidad_id AND viejo.id = g.id AND u.suspendida_desde IS NULL AND g.suspendido_desde IS NOT NULL
             AND g.pagado_hasta IS NULL
           RETURNING g.id, g.empresa_id, g.privada_id, viejo.suspendido_desde AS desde, u.id AS unidad_id, u.clave
         )
         INSERT INTO bitacora (empresa_id, privada_id, usuario_id, autor_sistema, entidad, entidad_id, accion, antes, despues, motivo)
         SELECT empresa_id, privada_id, NULL::uuid, 'migracion', 'tag', id::text, 'reanudar',
           jsonb_build_object('suspendidoDesde', to_char(desde, 'YYYY-MM'), 'pagadoHasta', NULL),
           jsonb_build_object('suspendidoDesde', NULL, 'pagadoHasta', NULL, 'unidadId', unidad_id, 'clave', clave, 'automatica', true), $2
         FROM espejo ORDER BY id`,
        [casas, MOTIVO],
      );
    }

    // 4. TAGs por su cuenta con la última entrada automática; no el que cubre una casa que sigue suspendida (manda la casa).
    if (tagsAuto.length) {
      await q.query(
        `WITH cambiados AS (
           UPDATE tags g SET suspendido_desde = NULL, actualizado_en = now() FROM tags viejo
           WHERE g.id = ANY ($1::uuid[]) AND viejo.id = g.id AND g.suspendido_desde IS NOT NULL AND g.pagado_hasta IS NULL
             AND NOT EXISTS (
               SELECT 1 FROM titulares t JOIN unidades u ON u.id = t.unidad_id JOIN privadas p ON p.id = g.privada_id
               WHERE t.id = g.titular_id AND t.privada_id = g.privada_id AND t.tipo = 'residente' AND t.estado = 'activo'
                 AND g.estado_admin <> 'cancelado' AND NOT g.sin_cobro AND p.modalidad_cobro = 'por_unidad' AND u.suspendida_desde IS NOT NULL)
           RETURNING g.id, g.empresa_id, g.privada_id, viejo.suspendido_desde AS desde
         )
         INSERT INTO bitacora (empresa_id, privada_id, usuario_id, autor_sistema, entidad, entidad_id, accion, antes, despues, motivo)
         SELECT empresa_id, privada_id, NULL::uuid, 'migracion', 'tag', id::text, 'reanudar',
           jsonb_build_object('suspendidoDesde', to_char(desde, 'YYYY-MM'), 'pagadoHasta', NULL),
           jsonb_build_object('suspendidoDesde', NULL, 'pagadoHasta', NULL, 'automatica', true), $2
         FROM cambiados ORDER BY id`,
        [tagsAuto, MOTIVO],
      );
    }

    for (const t of TABLAS_RLS) await q.query(`ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`);
  }

  /**
   * No-op a propósito: volver a suspender a quien nunca ha pagado es justo lo que el Chief decidió quitar (y el código de la 027 ya
   * no existe para sostenerlo). Si hiciera falta, el `up` de `1797277900000-suspension-sin-pagos` es la referencia.
   */
  public async down(): Promise<void> {
    // Intencionalmente vacío.
  }
}
