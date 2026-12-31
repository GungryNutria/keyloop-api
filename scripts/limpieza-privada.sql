-- Deja UNA privada sin datos operativos (titulares, TAGs, tickets, importaciones...) para importar de nuevo desde cero.
-- Conserva la empresa, la privada con su configuración, usuarios y accesos, precios, promos, descuentos, ciclos, logo, folios, bitácora
-- y el catálogo de domicilios (colonias, calles, edificios y casas; de las casas solo vacía lo pagado y la suspensión). Pasos, respaldo y restauración: scripts/limpieza-privada.md (léelo antes de ejecutar).
--
--   Conteo (por omisión, solo lectura):  psql ... -v privada=<uuid> -f limpieza-privada.sql
--   Ejecución (borra; no se deshace):    psql ... -v privada=<uuid> -v confirmar=BORRAR -f limpieza-privada.sql
--
-- Rol: el superusuario de la base. Las tablas tienen RLS forzado: el dueño y `keyloop_app` no ven las filas.
-- Si sale "lock timeout" o "deadlock detected", la base estaba en uso: no se borró nada; repite el paso.
-- Todo va en una transacción: cualquier error revierte todo. No desactiva triggers, llaves ni RLS.
-- Se detiene si la privada tiene pagos en línea o cuentas de residente, o si una migración nueva agregó una tabla sin clasificar aquí.

\encoding UTF8
\set ON_ERROR_STOP on
\set SHOW_CONTEXT never
\pset pager off

\if :{?privada}
\else
  DO $$ BEGIN RAISE EXCEPTION 'Falta el id de la privada: -v privada=<uuid>'; END $$;
\endif

\if :{?confirmar}
  SELECT :'confirmar' = 'BORRAR' AS ejecutar \gset
  \if :ejecutar
  \else
    DO $$ BEGIN RAISE EXCEPTION 'Confirmación no reconocida: para borrar usa exactamente -v confirmar=BORRAR; para solo contar, quita la variable'; END $$;
  \endif
\else
  \set ejecutar false
\endif

\if :ejecutar
  BEGIN ISOLATION LEVEL READ COMMITTED READ WRITE;
\else
  BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
\endif

SET LOCAL search_path = public, pg_temp;
-- Si alguna política filtrara filas, la consulta falla en lugar de contar o borrar de menos.
SET LOCAL row_security = off;
-- En un choque de candados el que cede es este script, nunca un cobro de otra privada: si él cierra el ciclo lo detecta a los 10 ms, y si
-- ya estaba esperando se rinde a los 800 ms, antes de que la otra transacción revise (`deadlock_timeout` = 1 s por omisión).
-- (`deadlock_timeout` solo lo cambia un superusuario: se pone abajo, después de revisar el rol.)
SET LOCAL lock_timeout = '800ms';

SELECT
  set_config('limpieza.privada', :'privada', true) AS x,
  set_config('limpieza.ejecutar', :'ejecutar', true) AS x2,
  -- En orden de borrado: cada tabla va antes que las que referencia.
  set_config('limpieza.borra', 'avisos_equipo_vistos,avisos_equipo,recordatorios_envios,recordatorios_corridas,avisos_whatsapp,consentimientos_whatsapp,reembolsos,devoluciones_ticket,solicitudes,solicitudes_factura,'
    || 'historial_pagos_importado,proyecciones_historial,carga_panel_tags,cargas_panel,panel_personas,ticket_renglones,tags,inventario_tags,inventario_bloques,tickets,turnos,'
    || 'cierres_correcciones,cierres_caja,cajas_iniciales,gastos,datos_fiscales,marbete_asignaciones,marbetes,vehiculos,enlaces_firma,enlaces_pre_registro,altas_en_espera,titulares,importaciones', true) AS x3,
  set_config('limpieza.conserva', 'colonias,calles,edificios,unidades,tarifas,ciclos_escolares,calendarios_cobro,calendario_dias,descuentos,promos,logos,series_folio,usuario_privadas,bitacora', true) AS x4,
  -- Evidencia que sus triggers no dejan borrar, y los documentos de titulares: borrar la fila perdería dónde está su archivo en el almacén. Con una
  -- sola fila, la limpieza no procede.
  set_config('limpieza.detiene', 'pagos_en_linea,pagos_en_linea_devoluciones,pagos_en_linea_alertas,pagos_terminos_aceptaciones,documentos_titular,firmas_impresiones,firmas_titular,cuentas_titulares', true) AS x5
\gset

-- Revisiones y conteo. No escribe: corre igual en los dos modos.
DO $$
DECLARE
  p uuid := current_setting('limpieza.privada')::uuid;
  borra text[] := string_to_array(current_setting('limpieza.borra'), ',');
  conserva text[] := string_to_array(current_setting('limpieza.conserva'), ',');
  detiene text[] := string_to_array(current_setting('limpieza.detiene'), ',');
  conteo jsonb := '{}';
  t text;
  n bigint;
  faltan text;
BEGIN
  IF NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
    RAISE EXCEPTION 'El rol % no se salta la RLS: usa el superusuario de la base', current_user;
  END IF;
  SET LOCAL deadlock_timeout = '10ms';

  -- Con la fila de la privada tomada, nadie puede insertar en ella (las llaves foráneas piden FOR KEY SHARE).
  IF current_setting('limpieza.ejecutar')::boolean THEN
    PERFORM 1 FROM privadas WHERE id = p FOR UPDATE;
  ELSE
    PERFORM 1 FROM privadas WHERE id = p;
  END IF;
  IF NOT FOUND THEN RAISE EXCEPTION 'No existe la privada %', p; END IF;

  SELECT string_agg(x, ', ') INTO faltan FROM unnest(borra || conserva || detiene) x WHERE to_regclass('public.' || x) IS NULL;
  IF faltan IS NOT NULL THEN RAISE EXCEPTION 'El esquema no es el esperado, faltan tablas: %', faltan; END IF;
  SELECT string_agg(c.relname, ', ' ORDER BY c.relname) INTO faltan
    FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'privada_id' AND NOT a.attisdropped
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') AND c.relname <> ALL (borra || conserva || detiene);
  IF faltan IS NOT NULL THEN RAISE EXCEPTION 'Hay tablas de la privada sin clasificar en este script: %', faltan; END IF;
  -- Un ON DELETE CASCADE o SET NULL borraría o cambiaría filas que este script no cuenta.
  SELECT string_agg(k.conname, ', ' ORDER BY k.conname) INTO faltan
    FROM pg_constraint k WHERE k.contype = 'f' AND k.confdeltype NOT IN ('a', 'r')
      AND k.confrelid IN (SELECT to_regclass('public.' || x) FROM unnest(borra) x);
  IF faltan IS NOT NULL THEN RAISE EXCEPTION 'Hay llaves foráneas que borran o cambian otras filas en cascada: %', faltan; END IF;

  FOREACH t IN ARRAY borra || conserva || detiene LOOP
    EXECUTE format('SELECT count(*) FROM %I WHERE privada_id = $1', t) INTO n USING p;
    conteo := conteo || jsonb_build_object(t, n);
  END LOOP;
  PERFORM set_config('limpieza.conteo', conteo::text, true);

  -- La cuenta de residente es global y se liga por celular; la sesión, el consentimiento y la bitácora cubren un celular que ya cambió.
  SELECT count(*) INTO n FROM cuentas_residente c
    WHERE EXISTS (SELECT 1 FROM titulares x WHERE x.privada_id = p AND x.celular = c.celular)
       OR EXISTS (SELECT 1 FROM sesiones_residente s JOIN titulares x ON x.id = s.titular_activo_id WHERE s.cuenta_id = c.id AND x.privada_id = p)
       OR EXISTS (SELECT 1 FROM avisos_whatsapp x WHERE x.privada_id = p AND x.cuenta_residente_id = c.id)
       OR EXISTS (SELECT 1 FROM bitacora x WHERE x.privada_id = p AND x.cuenta_residente_id = c.id);
  PERFORM set_config('limpieza.cuentas', n::text, true);
  SELECT count(*) INTO n FROM tickets WHERE privada_id = p AND (metodo = 'en_linea' OR autor_sistema IS NOT NULL);
  PERFORM set_config('limpieza.tickets_en_linea', n::text, true);
END $$;

\echo
\echo '== Privada'
SELECT id, nombre, estado FROM privadas WHERE id = :'privada'::uuid;

\echo '== Filas de la privada por tabla'
SELECT l.accion, x.tabla, (current_setting('limpieza.conteo')::jsonb ->> x.tabla)::bigint AS filas
FROM (VALUES (1, 'se borra', 'limpieza.borra'), (2, 'se conserva', 'limpieza.conserva'), (3, 'detiene si hay', 'limpieza.detiene')) l (orden, accion, lista)
CROSS JOIN LATERAL unnest(string_to_array(current_setting(l.lista), ',')) WITH ORDINALITY x (tabla, n)
ORDER BY l.orden, x.n;

\echo '== Cobros que se borran: confirma que TODOS son de prueba'
SELECT t.estado, t.metodo, count(*) AS tickets, (sum(t.total_centavos) / 100.0)::numeric(14, 2) AS total_pesos,
  min((t.creado_en AT TIME ZONE p.zona_horaria)::date) AS primero, max((t.creado_en AT TIME ZONE p.zona_horaria)::date) AS ultimo
FROM tickets t JOIN privadas p ON p.id = t.privada_id WHERE t.privada_id = :'privada'::uuid
GROUP BY t.estado, t.metodo ORDER BY t.estado, t.metodo;

\echo '== Facturas que se borran: con folio fiscal puede haber un CFDI timbrado ante el SAT'
SELECT estado, count(*) AS solicitudes, count(folio_fiscal) AS con_folio_fiscal
FROM solicitudes_factura WHERE privada_id = :'privada'::uuid GROUP BY estado ORDER BY estado;

\echo '== Motivos para detenerse (todo debe estar en 0)'
SELECT x.motivo, x.filas FROM (
  SELECT 1 AS orden, 'cuentas de residente ligadas a la privada' AS motivo, current_setting('limpieza.cuentas')::bigint AS filas
  UNION ALL SELECT 2, 'tickets cobrados en línea', current_setting('limpieza.tickets_en_linea')::bigint
  UNION ALL SELECT 3, d, (current_setting('limpieza.conteo')::jsonb ->> d)::bigint FROM unnest(string_to_array(current_setting('limpieza.detiene'), ',')) d
) x ORDER BY x.orden, x.motivo;

\if :ejecutar
  DO $$
  DECLARE
    p uuid := current_setting('limpieza.privada')::uuid;
    conteo jsonb := current_setting('limpieza.conteo')::jsonb;
    t text;
    n bigint;
    k record;
  BEGIN
    IF current_setting('limpieza.cuentas')::bigint > 0 THEN
      RAISE EXCEPTION 'DETENIDO: hay cuentas de residente ligadas a la privada. No se borró nada; revisa scripts/limpieza-privada.md';
    END IF;
    IF current_setting('limpieza.tickets_en_linea')::bigint > 0
       OR EXISTS (SELECT 1 FROM unnest(string_to_array(current_setting('limpieza.detiene'), ',')) d WHERE (conteo ->> d)::bigint > 0) THEN
      RAISE EXCEPTION 'DETENIDO: la privada tiene pagos en línea. No se borró nada; revisa scripts/limpieza-privada.md';
    END IF;

    -- Casi ninguna de estas llaves foráneas tiene índice y Postgres las revisa fila por fila: sin él, 15,000 TAGs tardan minutos u horas.
    -- Son de esta transacción (se quitan abajo o se revierten); crearlos frena las escrituras de todas las
    -- privadas en esas tablas hasta el final, y quitarlos (ACCESS EXCLUSIVE) también las lecturas.
    FOR k IN
      SELECT 'limpieza_tmp_' || c.oid AS indice, c.conrelid::regclass AS tabla, string_agg(quote_ident(a.attname), ', ' ORDER BY a.attnum) AS columnas
      FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey) AND a.attname <> 'privada_id'
      WHERE c.contype = 'f' AND c.confrelid IN (SELECT to_regclass('public.' || x) FROM unnest(string_to_array(current_setting('limpieza.borra'), ',')) x)
      GROUP BY c.oid, c.conrelid ORDER BY c.conrelid, c.oid
    LOOP
      EXECUTE format('CREATE INDEX %I ON %s (%s)', k.indice, k.tabla, k.columnas);
    END LOOP;

    FOREACH t IN ARRAY string_to_array(current_setting('limpieza.borra'), ',') LOOP
      EXECUTE format('DELETE FROM %I WHERE privada_id = $1', t) USING p;
      GET DIAGNOSTICS n = ROW_COUNT;
      IF n <> (conteo ->> t)::bigint THEN RAISE EXCEPTION '%: se contaron % filas y se borraron %', t, conteo ->> t, n; END IF;
    END LOOP;
    -- Las casas se quedan con su id; en cobro por casa, lo pagado y la suspensión eran de los cobros que se borraron.
    UPDATE unidades SET pagado_hasta = NULL, suspendida_desde = NULL, reanudada_periodo = NULL, actualizado_en = now()
      WHERE privada_id = p AND (pagado_hasta IS NOT NULL OR suspendida_desde IS NOT NULL OR reanudada_periodo IS NOT NULL);
    FOREACH t IN ARRAY string_to_array(current_setting('limpieza.conserva'), ',') LOOP
      EXECUTE format('SELECT count(*) FROM %I WHERE privada_id = $1', t) INTO n USING p;
      IF n <> (conteo ->> t)::bigint THEN RAISE EXCEPTION '%: debía conservar % filas y tiene %', t, conteo ->> t, n; END IF;
    END LOOP;

    FOR k IN SELECT oid::regclass AS indice FROM pg_class WHERE relkind = 'i' AND relnamespace = 'public'::regnamespace AND relname ~ '^limpieza_tmp_[0-9]+$' LOOP
      EXECUTE format('DROP INDEX %s', k.indice);
    END LOOP;

    -- La bitácora solo admite estos autores de sistema; `migracion` es el de los cambios hechos por SQL y no por una persona en el panel.
    INSERT INTO bitacora (empresa_id, privada_id, autor_sistema, entidad, entidad_id, accion, despues, motivo)
      SELECT empresa_id, id, 'migracion', 'privada', id::text, 'limpieza',
        jsonb_build_object('borradas', (SELECT jsonb_object_agg(x, conteo -> x) FROM unnest(string_to_array(current_setting('limpieza.borra'), ',')) x)),
        'Limpieza de datos operativos para importar de nuevo (scripts/limpieza-privada.sql)'
      FROM privadas WHERE id = p;
  END $$;
  COMMIT;
  \echo '== LISTO: se borraron las filas marcadas "se borra" y quedó una entrada en la bitácora.'
\else
  ROLLBACK;
  \echo '== SOLO CONTEO: no se borró nada. Para borrar, agrega -v confirmar=BORRAR'
\endif
