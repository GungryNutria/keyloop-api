import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Spec 027 (R1, R2 «existentes», P2): suspensión automática de lo que nunca ha registrado un pago. Escrita a mano.
 * Sin columna nueva: «automática» = suspendido con `pagado_hasta` nulo (`core/suspendido.ts#suspensionAutomatica`).
 * - Por TAG: los TAGs activos, con cobro, sin pagos y sin suspensión, de un titular activo, que no cubre una casa, pasan a
 *   `suspendido_desde` = H (el periodo en curso de su privada, la fórmula de `suspendido_vigente`). Quedan fuera las visitas y el
 *   personal especial (P5: los importados se corrigen en otra SPEC) y los `sin_cobro`.
 * - Por casa (privadas `por_unidad`): la casa sin cuota pagada y sin suspensión que cubre al menos un TAG pasa a `suspendida_desde` = H
 *   y sus TAGs cubiertos la espejan (como `espejarCasa`).
 * - Cada cambio deja su entrada `suspender` en la bitácora con `autor_sistema = 'migracion'`, el motivo de la suspensión automática y
 *   `automatica: true`. Sin solicitud ni devolución.
 * Idempotente: lo ya suspendido no cumple la regla. Es el mismo conteo que `scripts/conteo-sin-pagos.sql`, que debe dar 0 después.
 * Como `fin-sacado`, el dueño lee y escribe con RLS sin FORCE (no tiene política) y lo restituye al final.
 */
const TABLAS_RLS = ['privadas', 'titulares', 'tags', 'unidades', 'bitacora'];
/** Igual que `MOTIVO_SUSPENSION_AUTOMATICA` (core); se copia porque una migración aplicada no cambia con el código. */
const MOTIVO = 'Suspensión automática: sin pagos registrados';
const MOTIVO_DOWN = 'Se revirtió la migración suspension-sin-pagos: se quita la suspensión automática';

/** H por privada: `core/meses.ts#periodoDe` de hoy en su zona, con su día de inicio (la misma fórmula que `suspendido_vigente`). */
const PERIODOS = `SELECT p.id, p.modalidad_cobro, date_trunc('month', (now() AT TIME ZONE p.zona_horaria)::date - (p.dia_inicio_periodo - 1))::date AS h FROM privadas p`;

export class SuspensionSinPagos1797277900000 implements MigrationInterface {
  name = 'SuspensionSinPagos1797277900000';

  public async up(q: QueryRunner): Promise<void> {
    for (const t of TABLAS_RLS) await q.query(`ALTER TABLE ${t} NO FORCE ROW LEVEL SECURITY`);
    // Casas: la unidad y, en la misma sentencia, sus TAGs cubiertos (`cambiadas` da H: los CTE no ven lo que escriben los otros).
    await q.query(
      `WITH periodos AS (${PERIODOS}),
       casas AS (
         SELECT u.id, u.clave, x.h FROM unidades u JOIN periodos x ON x.id = u.privada_id
         WHERE x.modalidad_cobro = 'por_unidad' AND u.pagado_hasta IS NULL AND u.suspendida_desde IS NULL
           AND EXISTS (SELECT 1 FROM tags g JOIN titulares t ON t.id = g.titular_id
                       WHERE g.privada_id = u.privada_id AND g.estado_admin <> 'cancelado' AND NOT g.sin_cobro AND t.unidad_id = u.id AND t.tipo = 'residente' AND t.estado = 'activo')
         ORDER BY u.id FOR UPDATE OF u
       ), cambiadas AS (
         UPDATE unidades u SET suspendida_desde = c.h, actualizado_en = now() FROM casas c WHERE u.id = c.id
         RETURNING u.id, u.empresa_id, u.privada_id, c.clave, c.h
       ), espejo AS (
         UPDATE tags g SET suspendido_desde = c.h, actualizado_en = now() FROM cambiadas c, titulares t, tags viejo
         WHERE t.id = g.titular_id AND t.unidad_id = c.id AND t.tipo = 'residente' AND t.estado = 'activo' AND viejo.id = g.id
           AND g.privada_id = c.privada_id AND g.estado_admin <> 'cancelado' AND NOT g.sin_cobro AND g.suspendido_desde IS DISTINCT FROM c.h
         RETURNING g.id, g.empresa_id, g.privada_id, viejo.suspendido_desde AS antes, g.pagado_hasta, c.id AS unidad_id, c.clave, c.h
       )
       INSERT INTO bitacora (empresa_id, privada_id, usuario_id, autor_sistema, entidad, entidad_id, accion, antes, despues, motivo)
       SELECT empresa_id, privada_id, NULL::uuid, 'migracion', 'unidad', id::text, 'suspender',
         jsonb_build_object('suspendidaDesde', NULL, 'pagadoHasta', NULL),
         jsonb_build_object('suspendidaDesde', to_char(h, 'YYYY-MM'), 'pagadoHasta', NULL, 'automatica', true), $1
       FROM cambiadas
       UNION ALL
       SELECT empresa_id, privada_id, NULL::uuid, 'migracion', 'tag', id::text, 'suspender',
         jsonb_build_object('suspendidoDesde', to_char(antes, 'YYYY-MM'), 'pagadoHasta', to_char(pagado_hasta, 'YYYY-MM')),
         jsonb_build_object('suspendidoDesde', to_char(h, 'YYYY-MM'), 'pagadoHasta', to_char(pagado_hasta, 'YYYY-MM'), 'unidadId', unidad_id, 'clave', clave, 'automatica', true), $1
       FROM espejo`,
      [MOTIVO],
    );
    // TAGs por su cuenta (en por casa, los que no cubre una casa).
    await q.query(
      `WITH periodos AS (${PERIODOS}),
       candidatos AS (
         SELECT g.id, x.h FROM tags g JOIN titulares t ON t.id = g.titular_id JOIN periodos x ON x.id = g.privada_id
         WHERE g.estado_admin = 'activo' AND NOT g.sin_cobro AND g.pagado_hasta IS NULL AND g.suspendido_desde IS NULL AND t.estado = 'activo'
           AND t.tipo NOT IN ('visita_programada', 'personal_especial')
           AND NOT (x.modalidad_cobro = 'por_unidad' AND t.tipo = 'residente' AND t.unidad_id IS NOT NULL)
         ORDER BY g.id FOR UPDATE OF g
       ), cambiados AS (
         UPDATE tags g SET suspendido_desde = c.h, actualizado_en = now() FROM candidatos c WHERE g.id = c.id
         RETURNING g.id, g.empresa_id, g.privada_id, c.h
       )
       INSERT INTO bitacora (empresa_id, privada_id, usuario_id, autor_sistema, entidad, entidad_id, accion, antes, despues, motivo)
       SELECT empresa_id, privada_id, NULL::uuid, 'migracion', 'tag', id::text, 'suspender',
         jsonb_build_object('suspendidoDesde', NULL, 'pagadoHasta', NULL), jsonb_build_object('suspendidoDesde', to_char(h, 'YYYY-MM'), 'automatica', true), $1
       FROM cambiados ORDER BY id`,
      [MOTIVO],
    );
    for (const t of TABLAS_RLS) await q.query(`ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`);
  }

  /**
   * Quita solo lo que esta migración suspendió y sigue igual: TAG o casa cuya última entrada `suspender`/`reanudar` es la suya
   * (`migracion`, con su motivo) y sigue suspendido desde ese periodo y sin pagos. Lo que después se reactivó, se anuló o se volvió a
   * suspender por la API no se toca. Deja su entrada `reanudar` de autor `migracion` (la bitácora es de solo inserción).
   */
  public async down(q: QueryRunner): Promise<void> {
    for (const t of TABLAS_RLS) await q.query(`ALTER TABLE ${t} NO FORCE ROW LEVEL SECURITY`);
    for (const x of [
      { entidad: 'tag', tabla: 'tags', columna: 'suspendido_desde', clave: 'suspendidoDesde' },
      { entidad: 'unidad', tabla: 'unidades', columna: 'suspendida_desde', clave: 'suspendidaDesde' },
    ]) {
      await q.query(
        `WITH ultimas AS (
           SELECT DISTINCT ON (b.entidad_id) b.entidad_id, b.autor_sistema, b.accion, b.motivo, b.despues->>'${x.clave}' AS desde
           FROM bitacora b WHERE b.entidad = '${x.entidad}' AND b.accion IN ('suspender', 'reanudar') ORDER BY b.entidad_id, b.en DESC, b.id DESC
         ), cambiados AS (
           UPDATE ${x.tabla} f SET ${x.columna} = NULL, actualizado_en = now() FROM ultimas u
           WHERE u.autor_sistema = 'migracion' AND u.accion = 'suspender' AND u.motivo = $1 AND f.id::text = u.entidad_id
             AND f.pagado_hasta IS NULL AND to_char(f.${x.columna}, 'YYYY-MM') = u.desde
           RETURNING f.id, f.empresa_id, f.privada_id, u.desde
         )
         INSERT INTO bitacora (empresa_id, privada_id, usuario_id, autor_sistema, entidad, entidad_id, accion, antes, despues, motivo)
         SELECT empresa_id, privada_id, NULL::uuid, 'migracion', '${x.entidad}', id::text, 'reanudar',
           jsonb_build_object('${x.clave}', desde, 'pagadoHasta', NULL), jsonb_build_object('${x.clave}', NULL, 'pagadoHasta', NULL, 'automatica', true), $2
         FROM cambiados ORDER BY id`,
        [MOTIVO, MOTIVO_DOWN],
      );
    }
    for (const t of TABLAS_RLS) await q.query(`ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`);
  }
}
