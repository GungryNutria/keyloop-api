-- Spec 017 (S-3, go-live de la ola 3): conteo de los TAGs `sacado` por privada ANTES de desplegar la migración
-- `1797275800000-fin-sacado`, que los pasa a `cancelado` con motivo `sacado`. Solo lectura: no escribe nada.
--
-- Cómo correrlo: con psql contra la base de producción, con un rol que vea todas las filas (superusuario o BYPASSRLS).
-- `tags` tiene RLS forzado: con `keyloop_app` o con el dueño sin BYPASSRLS el conteo sale en 0 aunque haya sacados.
-- La primera consulta dice si el rol ve todo (`ve_todo` debe ser true).
--   psql "$URL_ADMIN" -f scripts/conteo-sacados.sql

BEGIN TRANSACTION READ ONLY;

SELECT current_user AS rol, (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user) AS ve_todo;

-- Tamaño de la bitácora: la migración la consulta una vez por TAG sacado (con índice) e inserta una entrada por TAG; sirve
-- para estimar cuánto tarda el arranque del contenedor que la corre.
SELECT count(*) AS filas_bitacora FROM bitacora;

-- Por privada: cuántos sacados hay, cuántos se sacaron en Keyloop (tienen su entrada `sacar` en la bitácora) y cuántos
-- llegaron así de la importación, y el rango de su pagado hasta. La última fila (privada NULL) es el total.
SELECT
  p.nombre AS privada,
  count(*) AS sacados,
  count(*) FILTER (WHERE EXISTS (
    SELECT 1 FROM bitacora b WHERE b.privada_id = g.privada_id AND b.entidad = 'tag' AND b.entidad_id = g.id::text AND b.accion = 'sacar'
  )) AS sacados_en_keyloop,
  count(*) FILTER (WHERE NOT EXISTS (
    SELECT 1 FROM bitacora b WHERE b.privada_id = g.privada_id AND b.entidad = 'tag' AND b.entidad_id = g.id::text AND b.accion = 'sacar'
  )) AS de_importacion,
  to_char(min(g.pagado_hasta), 'YYYY-MM') AS pagado_hasta_min,
  to_char(max(g.pagado_hasta), 'YYYY-MM') AS pagado_hasta_max
FROM tags g
JOIN privadas p ON p.id = g.privada_id
WHERE g.estado_admin = 'sacado'
GROUP BY ROLLUP (p.nombre)
ORDER BY p.nombre NULLS LAST;

ROLLBACK;
