-- SOLO en las ramas `prueba/conjunto-*`. Después de regresar a la versión publicada y volver a publicar el conjunto: el inventario y las facturas se ponen
-- al día con lo que hizo la vieja, que no los conoce. Con el superusuario (el rol dueño no ve filas por RLS), con las dos API apagadas. Se puede repetir.
BEGIN;
INSERT INTO inventario_tags (empresa_id, privada_id, numero, estado, estado_desde, origen)
  SELECT empresa_id, privada_id, numero, 'entregado', creado_en, 'existente' FROM tags WHERE asignacion_actual ORDER BY privada_id, numero
  ON CONFLICT (privada_id, numero) DO NOTHING;
-- Un número bloqueado que la vieja vendió queda entregado: su lista sale aquí para que alguien lo revise.
SELECT i.numero AS vendido_estando_bloqueado, i.motivo_bloqueo FROM inventario_tags i JOIN tags g ON g.privada_id = i.privada_id AND g.numero = i.numero AND g.asignacion_actual WHERE i.estado = 'bloqueado';
UPDATE inventario_tags i SET estado = 'entregado', motivo_bloqueo = NULL, estado_desde = g.creado_en, actualizado_en = now()
  FROM tags g WHERE g.privada_id = i.privada_id AND g.numero = i.numero AND g.asignacion_actual AND i.estado <> 'entregado';
UPDATE solicitudes_factura f SET estado = CASE f.estado WHEN 'hecha' THEN 'por_cancelar' ELSE 'cancelada' END, actualizado_en = now()
  FROM tickets t WHERE t.id = f.ticket_id AND t.estado = 'anulado' AND f.estado IN ('pendiente', 'hecha');
COMMIT;
