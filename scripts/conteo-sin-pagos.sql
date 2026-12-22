-- Spec 027 (R3): conteo, por privada, de lo que la migración `1797277900000-suspension-sin-pagos` suspende automáticamente (TAGs y
-- casas sin ningún pago registrado). El Chief lo revisa ANTES de desplegar a producción. Solo lectura: no escribe nada y no lleva
-- datos personales (solo el nombre de la privada y conteos).
--
-- Cómo correrlo: con psql contra la base de producción, con un rol que vea todas las filas (superusuario o BYPASSRLS).
-- `tags` tiene RLS forzado: con `keyloop_app` o con el dueño sin BYPASSRLS el conteo sale en 0 aunque haya pendientes.
-- La primera consulta dice si el rol ve todo (`ve_todo` debe ser true).
--   psql "$URL_ADMIN" -f scripts/conteo-sin-pagos.sql
--
-- Columnas (por privada):
-- - tags_sin_pagos: TAGs que la migración suspende por su cuenta (activos, con cobro, sin pagos ni suspensión, titular activo, no
--   cubiertos por una casa; sin visitas ni personal especial).
-- - casas_sin_pagos / tags_de_casas_sin_pagos: en privadas por casa, casas sin cuota pagada ni suspensión que cubren algún TAG, y
--   cuántos TAGs cubren (se suspenden con su casa).
-- - en_ultima_carga: de esos TAGs, cuántos están en la última carga al panel. Debe dar 0: sin pagos ya no entraban a la carga (spec
--   017), así que la migración no le quita la pluma a nadie.
-- - ya_automaticos: TAGs activos que ya tienen la suspensión automática (suspendidos con pagado hasta nulo).
-- - visitas_especiales_sin_pagos: aparte (P5): visitas y personal especial con cobro, sin pagos ni suspensión (los importados sin
--   `sin_cobro`, y el personal especial con precio dado de alta antes de la 027); la migración no los toca: se corrigen en otra SPEC.
-- Después de la migración (y después de cada camino de la API) tags_sin_pagos, casas_sin_pagos y en_ultima_carga dan 0.

BEGIN TRANSACTION READ ONLY;

SELECT current_user AS rol, (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user) AS ve_todo;

WITH tags_pendientes AS (
  SELECT g.id, g.privada_id FROM tags g JOIN titulares t ON t.id = g.titular_id JOIN privadas p ON p.id = g.privada_id
  WHERE g.estado_admin = 'activo' AND NOT g.sin_cobro AND g.pagado_hasta IS NULL AND g.suspendido_desde IS NULL AND t.estado = 'activo'
    AND t.tipo NOT IN ('visita_programada', 'personal_especial')
    AND NOT (p.modalidad_cobro = 'por_unidad' AND t.tipo = 'residente' AND t.unidad_id IS NOT NULL)
), casas_pendientes AS (
  SELECT u.id, u.privada_id FROM unidades u JOIN privadas p ON p.id = u.privada_id
  WHERE p.modalidad_cobro = 'por_unidad' AND u.pagado_hasta IS NULL AND u.suspendida_desde IS NULL
    AND EXISTS (SELECT 1 FROM tags g JOIN titulares t ON t.id = g.titular_id
                WHERE g.privada_id = u.privada_id AND g.estado_admin <> 'cancelado' AND NOT g.sin_cobro AND t.unidad_id = u.id AND t.tipo = 'residente' AND t.estado = 'activo')
), tags_de_casas AS (
  SELECT g.id, g.privada_id FROM tags g JOIN titulares t ON t.id = g.titular_id JOIN casas_pendientes c ON c.id = t.unidad_id
  WHERE g.privada_id = c.privada_id AND g.estado_admin <> 'cancelado' AND NOT g.sin_cobro AND t.tipo = 'residente' AND t.estado = 'activo'
), ultima_carga AS (
  SELECT DISTINCT ON (c.privada_id) c.privada_id, c.id FROM cargas_panel c ORDER BY c.privada_id, c.generada_en DESC, c.id DESC
), en_carga AS (
  SELECT x.privada_id, count(*) AS n
  FROM (SELECT id, privada_id FROM tags_pendientes UNION SELECT id, privada_id FROM tags_de_casas) x
  JOIN ultima_carga u ON u.privada_id = x.privada_id JOIN carga_panel_tags ct ON ct.carga_id = u.id AND ct.tag_id = x.id
  GROUP BY x.privada_id
)
SELECT
  p.nombre AS privada,
  p.modalidad_cobro,
  (SELECT count(*) FROM tags_pendientes x WHERE x.privada_id = p.id)::int AS tags_sin_pagos,
  (SELECT count(*) FROM casas_pendientes x WHERE x.privada_id = p.id)::int AS casas_sin_pagos,
  (SELECT count(*) FROM tags_de_casas x WHERE x.privada_id = p.id)::int AS tags_de_casas_sin_pagos,
  COALESCE((SELECT n FROM en_carga x WHERE x.privada_id = p.id), 0)::int AS en_ultima_carga,
  (SELECT count(*) FROM tags g WHERE g.privada_id = p.id AND g.estado_admin = 'activo' AND g.suspendido_desde IS NOT NULL AND g.pagado_hasta IS NULL)::int AS ya_automaticos,
  (SELECT count(*) FROM tags g JOIN titulares t ON t.id = g.titular_id
   WHERE g.privada_id = p.id AND g.estado_admin = 'activo' AND NOT g.sin_cobro AND g.pagado_hasta IS NULL AND g.suspendido_desde IS NULL AND t.estado = 'activo'
     AND t.tipo IN ('visita_programada', 'personal_especial'))::int AS visitas_especiales_sin_pagos
FROM privadas p
ORDER BY p.nombre, p.id;

ROLLBACK;
