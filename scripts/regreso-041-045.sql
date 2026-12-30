-- Después de regresar a la versión anterior a la 041 y antes de volver a publicar: pone al día el inventario de TAGs y las facturas con lo que hizo esa
-- versión, que no los conoce. Pasos y respaldo: scripts/regreso-041-045.md (léelo antes de ejecutar).
--
--   psql ... -v lista=/ruta/vendidos-bloqueados.csv -f regreso-041-045.sql
--
-- Rol: el superusuario de la base. Las tablas tienen RLS forzado: el dueño y `keyloop_app` no ven las filas.
-- Con las dos API apagadas. Todo va en una transacción: cualquier error revierte todo. Repetirlo no cambia nada.

\encoding UTF8
\set ON_ERROR_STOP on
\set SHOW_CONTEXT never
\pset pager off
\if :{?lista}
\else
  \set lista vendidos-bloqueados.csv
\endif

BEGIN;
SET LOCAL search_path = public, pg_temp;
DO $$ BEGIN
  IF NOT (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user) THEN
    RAISE EXCEPTION 'El rol % no ve todas las filas (RLS): usa el superusuario de la base. No se cambió nada.', current_user;
  END IF;
END $$;
-- Si alguna política filtrara filas, la consulta falla en lugar de reparar de menos.
SET LOCAL row_security = off;
SET LOCAL lock_timeout = '5s';
LOCK TABLE tickets, tags, solicitudes_factura, inventario_tags IN SHARE ROW EXCLUSIVE MODE;

\echo '== TAGs que tiene alguien y faltaban en el inventario'
INSERT INTO inventario_tags (empresa_id, privada_id, numero, estado, estado_desde, origen)
  SELECT empresa_id, privada_id, numero, 'entregado', creado_en, 'existente' FROM tags WHERE asignacion_actual ORDER BY privada_id, numero
  ON CONFLICT (privada_id, numero) DO NOTHING;

-- Antes de quitarles el bloqueo: la bitácora es de solo inserción, así que ahí no se pierde que era robado.
\echo '== TAGs que se vendieron estando bloqueados'
INSERT INTO bitacora (empresa_id, privada_id, autor_sistema, entidad, entidad_id, accion, antes, despues, motivo)
  SELECT i.empresa_id, i.privada_id, 'migracion', 'inventario_tag', i.id::text, 'regreso',
    jsonb_build_object('numero', i.numero, 'estado', 'bloqueado', 'motivoBloqueo', i.motivo_bloqueo), jsonb_build_object('numero', i.numero, 'estado', 'en_uso'),
    'Se entregó estando bloqueado, con la versión anterior al inventario (scripts/regreso-041-045.sql)'
  FROM inventario_tags i JOIN tags g ON g.privada_id = i.privada_id AND g.numero = i.numero AND g.asignacion_actual
  WHERE i.estado = 'bloqueado' ORDER BY i.privada_id, i.numero;

\echo '== TAGs que tiene alguien y salían como Libres, bloqueados o retirados'
UPDATE inventario_tags i SET estado = 'entregado', motivo_bloqueo = NULL, estado_desde = g.creado_en, actualizado_en = now()
  FROM tags g WHERE g.privada_id = i.privada_id AND g.numero = i.numero AND g.asignacion_actual AND i.estado <> 'entregado';

-- Como `anularFactura` en la API: la pendiente ya no se hace; la hecha queda por cancelar ante el SAT, con su folio. Desde la migración 1797281500000, la
-- pendiente queda además ligada a los datos fiscales vigentes del titular.
SELECT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'solicitudes_factura'::regclass AND attname = 'datos_fiscales_id' AND NOT attisdropped) AS versiones \gset
\if :versiones
  \set liga ', datos_fiscales_id = CASE f.estado WHEN \'pendiente\' THEN (SELECT v.id FROM datos_fiscales v WHERE v.titular_id = t.titular_id AND v.activo) ELSE f.datos_fiscales_id END'
\else
  \set liga ''
\endif
\echo '== Facturas de tickets anulados'
UPDATE solicitudes_factura f SET estado = CASE f.estado WHEN 'hecha' THEN 'por_cancelar' ELSE 'cancelada' END, motivo_cancelacion = 'Se anuló el ticket', actualizado_en = now() :liga
  FROM tickets t WHERE t.id = f.ticket_id AND t.estado = 'anulado' AND f.estado IN ('pendiente', 'hecha');
COMMIT;

-- Sale de la bitácora: si se repite, la lista sigue completa.
\pset format csv
\o :lista
SELECT p.nombre AS privada, b.antes->>'numero' AS numero, b.antes->>'motivoBloqueo' AS motivo, to_char(b.en AT TIME ZONE p.zona_horaria, 'YYYY-MM-DD HH24:MI') AS reparado
  FROM bitacora b JOIN privadas p ON p.id = b.privada_id
  WHERE b.entidad = 'inventario_tag' AND b.accion = 'regreso' ORDER BY 1, 2;
\o
\pset format aligned
\echo '== LISTO: los TAGs que se vendieron estando bloqueados quedaron en' :'lista'
