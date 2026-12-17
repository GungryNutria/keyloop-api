import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Spec 017 (S-3; T-0 D-5, D-8, D-12): fin de SACAR. Escrita a mano.
 * - `bitacora.autor_sistema` (solo 'migracion'): una entrada escrita por una migración, sin usuario ni cuenta de residente.
 *   `bitacora_autor_ck` pasa a "exactamente uno de usuario_id, cuenta_residente_id y autor_sistema".
 * - Cada TAG `sacado` pasa a `cancelado` con `motivo_estado = 'sacado'` y `baja_en` = cuándo se sacó (la última entrada `sacar`
 *   de su bitácora o, si vino de la importación y no la tiene, su `actualizado_en`), con su entrada de bitácora `tag/cancelar`
 *   de autor `migracion`. Su `pagado_hasta` no cambia (al reactivarlo debe los meses que estuvo cancelado, P5).
 * - `tags_estado_admin_ck` ya no admite `sacado`. `ticket_renglones.estado_admin_anterior` lo sigue admitiendo: es historia de
 *   reposiciones; al anular una de esas el TAG vuelve a `cancelado` con motivo `sacado` (D-6, en la API).
 * Idempotente: sin sacados no escribe nada y lo de esquema usa IF EXISTS / IF NOT EXISTS.
 * Como en `telefono-provisional`, el dueño lee y escribe con RLS sin FORCE (no tiene política) y lo restituye al final.
 */
const TABLAS_RLS = ['tags', 'bitacora'];
const MOTIVO = 'SACAR deja de existir: el TAG sacado pasa a Cancelado (spec 017)';
const MOTIVO_DOWN = 'Se revirtió la migración fin-sacado: el TAG vuelve a SACADO';

export class FinSacado1797275800000 implements MigrationInterface {
  name = 'FinSacado1797275800000';

  public async up(q: QueryRunner): Promise<void> {
    await q.query('ALTER TABLE bitacora ADD COLUMN IF NOT EXISTS autor_sistema text NULL');
    await q.query('ALTER TABLE bitacora DROP CONSTRAINT IF EXISTS bitacora_autor_sistema_ck');
    await q.query("ALTER TABLE bitacora ADD CONSTRAINT bitacora_autor_sistema_ck CHECK (autor_sistema IS NULL OR autor_sistema IN ('migracion'))");
    await q.query('ALTER TABLE bitacora DROP CONSTRAINT IF EXISTS bitacora_autor_ck');
    await q.query('ALTER TABLE bitacora ADD CONSTRAINT bitacora_autor_ck CHECK (num_nonnulls(usuario_id, cuenta_residente_id, autor_sistema) = 1)');

    for (const t of TABLAS_RLS) await q.query(`ALTER TABLE ${t} NO FORCE ROW LEVEL SECURITY`);
    // `baja_en` va explícito: el disparador `tags_baja_en` conserva el que llega (COALESCE) y solo pone now() si es nulo. Solo
    // cuentan los `sacar` de una persona: el que deja el `down` (autor `migracion`) no mueve la fecha en un ciclo down → up.
    // `b.privada_id = g.privada_id` deja que la subconsulta use `bitacora_entidad (privada_id, entidad, entidad_id, en)`.
    await q.query(
      `WITH sacados AS (
         SELECT g.id, g.motivo_estado,
           COALESCE((
             SELECT max(b.en) FILTER (WHERE b.autor_sistema IS NULL) FROM bitacora b
             WHERE b.privada_id = g.privada_id AND b.entidad = 'tag' AND b.entidad_id = g.id::text AND b.accion = 'sacar'
           ), g.actualizado_en) AS baja
         FROM tags g WHERE g.estado_admin = 'sacado' FOR UPDATE
       ), cambiados AS (
         UPDATE tags g SET estado_admin = 'cancelado', motivo_estado = 'sacado', baja_en = s.baja
         FROM sacados s WHERE g.id = s.id
         RETURNING g.id, g.empresa_id, g.privada_id, s.motivo_estado AS motivo_anterior
       )
       INSERT INTO bitacora (empresa_id, privada_id, usuario_id, autor_sistema, entidad, entidad_id, accion, antes, despues, motivo)
       SELECT c.empresa_id, c.privada_id, NULL, 'migracion', 'tag', c.id::text, 'cancelar',
         jsonb_build_object('estadoAdmin', 'sacado', 'motivoEstado', c.motivo_anterior), jsonb_build_object('estadoAdmin', 'cancelado', 'motivoEstado', 'sacado'), $1
       FROM cambiados c ORDER BY c.id`,
      [MOTIVO],
    );
    for (const t of TABLAS_RLS) await q.query(`ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`);

    await q.query('ALTER TABLE tags DROP CONSTRAINT IF EXISTS tags_estado_admin_ck');
    await q.query("ALTER TABLE tags ADD CONSTRAINT tags_estado_admin_ck CHECK (estado_admin IN ('activo', 'cancelado', 'pendiente_activar'))");
  }

  /**
   * Devuelve a `sacado` los TAGs que esta migración canceló y siguen igual (cancelados con motivo `sacado` y su entrada de
   * autor `migracion` como la más reciente de `cancelar`), con su motivo anterior; la bitácora deja otra entrada `migracion`.
   * La bitácora es de solo inserción: `autor_sistema` y su CHECK se quedan (el código anterior no los usa ni los rompe).
   */
  public async down(q: QueryRunner): Promise<void> {
    await q.query('ALTER TABLE tags DROP CONSTRAINT IF EXISTS tags_estado_admin_ck');
    await q.query("ALTER TABLE tags ADD CONSTRAINT tags_estado_admin_ck CHECK (estado_admin IN ('activo', 'sacado', 'cancelado', 'pendiente_activar'))");
    for (const t of TABLAS_RLS) await q.query(`ALTER TABLE ${t} NO FORCE ROW LEVEL SECURITY`);
    await q.query(
      `WITH migrados AS (
         SELECT DISTINCT ON (b.entidad_id) b.entidad_id, b.autor_sistema, b.antes->>'motivoEstado' AS motivo_anterior
         FROM bitacora b WHERE b.entidad = 'tag' AND b.accion = 'cancelar' ORDER BY b.entidad_id, b.en DESC, b.id DESC
       ), cambiados AS (
         UPDATE tags g SET estado_admin = 'sacado', motivo_estado = m.motivo_anterior
         FROM migrados m WHERE m.autor_sistema = 'migracion' AND g.id::text = m.entidad_id AND g.estado_admin = 'cancelado' AND g.motivo_estado = 'sacado'
         RETURNING g.id, g.empresa_id, g.privada_id, m.motivo_anterior
       )
       INSERT INTO bitacora (empresa_id, privada_id, usuario_id, autor_sistema, entidad, entidad_id, accion, antes, despues, motivo)
       SELECT c.empresa_id, c.privada_id, NULL, 'migracion', 'tag', c.id::text, 'sacar',
         jsonb_build_object('estadoAdmin', 'cancelado', 'motivoEstado', 'sacado'), jsonb_build_object('estadoAdmin', 'sacado', 'motivoEstado', c.motivo_anterior), $1
       FROM cambiados c ORDER BY c.id`,
      [MOTIVO_DOWN],
    );
    for (const t of TABLAS_RLS) await q.query(`ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`);
  }
}
