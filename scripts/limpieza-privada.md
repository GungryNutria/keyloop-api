# Limpiar una privada para importar de nuevo

`limpieza-privada.sql` deja **una** privada sin datos operativos y conserva su configuración. Borra **todos** sus cobros, no solo los de
prueba: si la privada ya cobró de verdad, no lo uses. Se corre a mano con `psql` en la terminal del contenedor de Postgres; la API no lo usa.

## Qué hace con cada tabla

| | Tablas |
|---|---|
| Borra | `titulares`, `enlaces_firma`, `enlaces_pre_registro`, `altas_en_espera`, `vehiculos`, `tags`, `inventario_tags`, `inventario_bloques`, `datos_fiscales`, `marbetes`, `marbete_asignaciones`, `tickets`, `ticket_renglones`, `turnos`, `solicitudes`, `solicitudes_factura`, `reembolsos`, `devoluciones_ticket`, `gastos`, `cierres_caja`, `cierres_correcciones`, `cajas_iniciales`, `importaciones`, `historial_pagos_importado`, `cargas_panel`, `carga_panel_tags`, `panel_personas`, `proyecciones_historial`, `avisos_whatsapp`, `consentimientos_whatsapp`, `recordatorios_corridas`, `recordatorios_envios`, `avisos_equipo`, `avisos_equipo_vistos` |
| Conserva | `empresas`, `privadas`, `usuarios`, `usuario_privadas`, `sesiones`, `tarifas`, `promos`, `descuentos`, `ciclos_escolares`, `logos`, `colonias`, `calles`, `edificios`, `unidades` (solo se vacía lo pagado y la suspensión de cada casa), `series_folio`, `bitacora` |
| Se detiene si hay | `pagos_en_linea`, `pagos_en_linea_devoluciones`, `pagos_en_linea_alertas`, `pagos_terminos_aceptaciones`, `documentos_titular` (sus archivos están en el almacén), `firmas_impresiones`, `firmas_titular`, tickets en línea, `cuentas_residente` ligadas a la privada, `cuentas_titulares` |
| No toca (globales) | `cuentas_residente`, `sesiones_residente`, `codigos_residente`, `limites_residente`, `avisos_privacidad_*`, `intentos_acceso`, `pagos_barrido_latido`, `documentos_borrado_latido`, `frases_dia`, `migrations`, `typeorm_metadata` |

Una migración que agregue una tabla con `privada_id` hace fallar el script hasta que se clasifique en él. También falla si una llave foránea hacia
lo que se borra tiene `CASCADE` o `SET NULL`.

## Efectos que hay que conocer

- **Folios:** no se reinician; el siguiente ticket sigue la numeración, así ningún folio impreso o anotado en la bitácora se repite.
- **Bitácora:** es de solo inserción y se queda completa, incluidos los datos personales que ya tenía en `antes` / `despues`. Sus entradas viejas
  apuntan a registros que ya no existen. El script agrega una entrada `privada` / `limpieza` con los conteos.
- **Caja:** al borrar los cierres, el siguiente vuelve a pedir el saldo inicial.
- **Panel:** se pierde la relación titular → Person ID y la carga anterior, así que la siguiente carga no avisa qué TAGs salen y reutiliza Person ID.
  Si alguna carga ya se subió al panel, descárgala antes, y después reemplaza la lista completa del panel en lugar de agregarle la nueva.
- **Inventario de TAGs:** se borra completo, también los bloques. La caja no vende TAGs nuevos ni repone hasta registrarlos otra vez, después de importar:
  limpiar, importar, registrar bloques, vender. Un bloque registrado antes de limpiar se pierde.
- **WhatsApp:** se borra el consentimiento de cada titular con su historial (las decisiones quedan en la bitácora) y hay que volver a pedirlo.
- **Domicilios:** colonias, calles, edificios y casas se quedan, también los que creó la importación vieja; las calles sin casas que sobren se dan de baja
  desde el panel. Las casas conservan su id y quedan sin nada pagado ni suspendido.

## Pasos

Mientras borra (segundos), las **escrituras** de todas las privadas esperan y al final también las **lecturas**. Hazlo fuera del horario de caja y sin
coincidir con el respaldo diario, con reportes ni con una importación.

Todo va en la terminal (`bash`) del contenedor de Postgres, con el superusuario de la base. Cambia los valores de las dos últimas líneas:

```bash
export PGUSER="${POSTGRES_USER:-postgres}"
export BD=nombre_de_la_base
export PRIVADA=id-de-la-privada
```

Si la terminal se reconecta, las variables se pierden: **repite los `export`**. Los bloques de abajo empiezan revisándolas y, si falta alguna, se detienen con
`repite los export` sin hacer nada; pega cada bloque completo.

No reinicies ni vuelvas a desplegar la base hasta terminar el paso 7: lo que está en `/tmp` se pierde si el contenedor se recrea.

### 0. Revisa la base

```bash
: "${PGUSER:?repite los export}" "${BD:?repite los export}" "${PRIVADA:?repite los export}" &&
psql -X -d "$BD" -c 'SHOW deadlock_timeout'
```

Debe ser **mayor que 800 ms** (lo normal es `1s`). Si no, no sigas: en un choque de candados podría abortar el cobro de otra privada en lugar del script.

### 1. Mete el script al contenedor

- **Terminal web del contenedor (Coolify):** escribe las dos primeras líneas, pega el archivo completo y cierra con `FIN_SCRIPT` en su propia línea.

  ```text
  set +H
  cat > /tmp/limpieza-privada.sql <<'FIN_SCRIPT'
  (pega aquí todo limpieza-privada.sql)
  FIN_SCRIPT
  ```

- **Terminal del servidor:** `docker cp limpieza-privada.sql <contenedor>:/tmp/limpieza-privada.sql`

Compara `sha256sum /tmp/limpieza-privada.sql` con el del repo (`sha256sum scripts/limpieza-privada.sql`). Si no es igual, no sigas.

### 2. Cuenta (no cambia nada)

Revisa el nombre de la privada, que los cobros sean todos de prueba, que ninguna factura tenga folio fiscal real y que los motivos para detenerse estén en 0.

```bash
: "${PGUSER:?repite los export}" "${BD:?repite los export}" "${PRIVADA:?repite los export}" &&
psql -X -d "$BD" -v privada="$PRIVADA" -f /tmp/limpieza-privada.sql
```

### 3. Respalda y prueba el respaldo

Lo que cualquiera capture entre el respaldo y el borrado **no se recupera**: que nadie use la privada desde aquí. Restaurar en una base aparte ocupa otro
tanto de disco.

```bash
: "${PGUSER:?repite los export}" "${BD:?repite los export}" "${PRIVADA:?repite los export}" &&
pg_dump -d "$BD" -Fc -f /tmp/antes-limpieza.dump &&
createdb -T template0 -O keyloop_owner keyloop_respaldo &&
pg_restore --exit-on-error -d keyloop_respaldo /tmp/antes-limpieza.dump && echo RESPALDO RESTAURADO &&
psql -X -d "$BD" -v privada="$PRIVADA" -f /tmp/limpieza-privada.sql > /tmp/conteo-actual.txt 2>&1 &&
psql -X -d keyloop_respaldo -v privada="$PRIVADA" -f /tmp/limpieza-privada.sql > /tmp/conteo-respaldo.txt 2>&1 &&
grep -c 'SOLO CONTEO' /tmp/conteo-actual.txt /tmp/conteo-respaldo.txt &&
diff /tmp/conteo-actual.txt /tmp/conteo-respaldo.txt && echo CONTEOS IGUALES
```

Sigue solo si salen `RESPALDO RESTAURADO`, un 1 en cada conteo y `CONTEOS IGUALES`. Se detiene en el primer error; para repetirlo, antes `dropdb --if-exists keyloop_respaldo`.

### 4. Saca el respaldo del contenedor

Tiene datos personales de todas las privadas: guárdalo en un lugar privado, nunca en el repo ni en un chat. Anota `sha256sum /tmp/antes-limpieza.dump`.

- **Terminal del servidor (la vía principal):** `docker cp <contenedor>:/tmp/antes-limpieza.dump .` y de ahí a tu equipo con `scp`. Es el mismo archivo que
  probaste. Verifica la copia en tu equipo (en Windows, `certutil -hashfile antes-limpieza.dump SHA256`): debe dar el mismo valor.
- **Solo la terminal web del contenedor:** en Coolify, en los respaldos de la base, haz uno en este momento y descárgalo. **Esa copia queda sin probar:** la
  restauración que probaste es la de `/tmp/antes-limpieza.dump`, que se conserva en el contenedor hasta el paso 7. Probar la descargada exige meterla al contenedor
  desde la terminal del servidor. Según la versión de Coolify puede venir sin dueños ni permisos: así sirve para la opción A, no para la B.
- **`base64`, solo para un archivo de decenas de KB:** la terminal web suele guardar unas 1,000 líneas y 420 KB ya son unas 7,400. Cópialo por tramos
  (`base64 /tmp/antes-limpieza.dump | sed -n '1,900p'`, luego `'901,1800p'`, etc.), júntalos en orden en `respaldo.txt`, conviértelo con
  `certutil -decode respaldo.txt antes-limpieza.dump` y verifica el valor como arriba.

### 5. Borra

Repite antes el conteo y compáralo con el del respaldo; si cambió algo, vuelve al paso 3 (`dropdb keyloop_respaldo` primero).

```bash
: "${PGUSER:?repite los export}" "${BD:?repite los export}" "${PRIVADA:?repite los export}" &&
psql -X -d "$BD" -v privada="$PRIVADA" -f /tmp/limpieza-privada.sql 2>&1 | diff - /tmp/conteo-respaldo.txt && echo CONTEOS IGUALES
```

```bash
: "${PGUSER:?repite los export}" "${BD:?repite los export}" "${PRIVADA:?repite los export}" &&
psql -X -d "$BD" -v privada="$PRIVADA" -v confirmar=BORRAR -f /tmp/limpieza-privada.sql
```

Termina con `== LISTO`. Con cualquier error no borró nada. Si es `lock timeout` o `deadlock detected`, alguien estaba usando la base y el script cedió: repite el paso.

### 6. Verifica e importa

Repite el paso 2: todo lo de "se borra" debe estar en 0. Luego importa desde el panel y registra los bloques de TAGs que hay en la caja (Inventario). El script se puede repetir si hay que reintentar la importación.

### 7. Quita los archivos y la base de prueba

Cuando la importación esté revisada y la copia externa hecha (paso 4). Si esa copia es la de Coolify sin probar, aquí quitas la única restauración probada: espera a estar
seguro de que no la necesitas. Tienen datos personales y no se deben quedar en el servidor:

```bash
dropdb keyloop_respaldo
rm -f /tmp/antes-limpieza.dump /tmp/limpieza-privada.sql /tmp/conteo-actual.txt /tmp/conteo-respaldo.txt /tmp/restaurar-privada.sql
```

Borra también las copias que hayan quedado en el servidor por `docker cp` y el `respaldo.txt` de tu equipo.

## Restaurar

Las dos opciones parten de `keyloop_respaldo` (paso 3). Si ya la quitaste pero `/tmp/antes-limpieza.dump` sigue en el
contenedor, basta con crearla otra vez. Si tampoco está, primero hay que meter tu copia, y eso exige la terminal del servidor: súbela con `scp` y luego
`docker cp antes-limpieza.dump <contenedor>:/tmp/antes-limpieza.dump` (la descargada de Coolify, con ese mismo nombre de destino). Solo si es de decenas de KB
puedes pegarla en la terminal web, por tramos, en `base64 -d > /tmp/antes-limpieza.dump <<'FIN_B64'`. Compara el `sha256sum` con el que anotaste y créala:

```bash
createdb -T template0 -O keyloop_owner keyloop_respaldo &&
pg_restore --exit-on-error -d keyloop_respaldo /tmp/antes-limpieza.dump && echo RESPALDO RESTAURADO
```

**A. Solo la privada** (lo normal: las demás privadas conservan lo que hayan hecho después). La privada debe estar vacía; si ya se importó algo, repite antes el borrado del paso 5.
Va en una transacción: con cualquier error no cambia nada.

- **Domicilios:** a cada casa del respaldo le devuelve, por su id, lo pagado y la suspensión (`pagado_hasta`, `suspendida_desde`, `reanudada_periodo`), lo único que
  la limpieza le quita. **No revierte el catálogo:** las colonias, calles, edificios y casas agregados, renombrados, movidos o dados de baja después del respaldo se quedan
  como están, y cada titular vuelve a su misma casa, con el domicilio que tenga hoy.
- **Si una casa se dio de baja después del respaldo**, sus residentes regresan a ella y sigue en baja. El bloque las lista al final en `casa_en_baja_con_residentes`;
  con `(0 rows)` no hay nada que hacer. Agrega cada una otra vez desde el panel con la misma calle, edificio y casa: es la misma, con su mismo id, lo pagado y la suspensión.
  **Si `calle_estado` dice `baja`, primero crea la calle** en Configuración con el mismo nombre, su misma colonia y **exactamente la `clave_corta` de la lista**. Si la caja la
  crea al agregar la casa, recibe otra clave corta: sale una casa nueva, sin lo pagado ni la suspensión, y sus residentes se quedan en la otra. Si ya hay una calle activa con ese nombre y otra clave corta, no agregues la casa: pide ayuda.
- **Si una casa del respaldo ya no existe** se detiene con `casas del respaldo que ya no existen` y sus id, sin restaurar nada. El sistema nunca borra casas (solo las
  da de baja, y esas sí existen): alguien la borró a mano. Averigua qué pasó antes de seguir; la opción B sí la recupera.
- **No regresan** los enlaces de firma y de pre-registro ni las altas en espera, que son temporales: se vuelven a generar en la caja. La bitácora tampoco se revierte.

```bash
: "${PGUSER:?repite los export}" "${BD:?repite los export}" "${PRIVADA:?repite los export}" &&
bash <<'FIN'
set -euo pipefail
TABLAS="importaciones titulares vehiculos marbetes marbete_asignaciones datos_fiscales gastos cajas_iniciales cierres_caja cierres_correcciones turnos tickets tags
  inventario_bloques inventario_tags
  ticket_renglones panel_personas cargas_panel carga_panel_tags proyecciones_historial historial_pagos_importado solicitudes_factura
  solicitudes reembolsos devoluciones_ticket consentimientos_whatsapp avisos_whatsapp recordatorios_corridas recordatorios_envios
  avisos_equipo avisos_equipo_vistos"
{
  echo 'BEGIN;'
  # Las casas no se borraron: solo se les devuelve lo pagado y la suspensión.
  CASA="id, pagado_hasta, suspendida_desde, reanudada_periodo"
  echo "CREATE TEMP TABLE casas_respaldo ON COMMIT DROP AS SELECT $CASA FROM public.unidades WITH NO DATA;"
  echo "COPY casas_respaldo ($CASA) FROM stdin;"
  psql -X -d keyloop_respaldo -c "COPY (SELECT $CASA FROM public.unidades WHERE privada_id = '$PRIVADA') TO STDOUT"
  echo '\.'
  cat <<SQL
DO \$\$
DECLARE faltan text;
BEGIN
  SELECT string_agg(r.id::text, ', ') INTO faltan FROM casas_respaldo r
    WHERE NOT EXISTS (SELECT 1 FROM public.unidades u WHERE u.id = r.id AND u.privada_id = '$PRIVADA');
  IF faltan IS NOT NULL THEN RAISE EXCEPTION 'casas del respaldo que ya no existen: %', faltan; END IF;
END \$\$;
UPDATE public.unidades u
  SET pagado_hasta = r.pagado_hasta, suspendida_desde = r.suspendida_desde, reanudada_periodo = r.reanudada_periodo, actualizado_en = now()
  FROM casas_respaldo r
  WHERE u.id = r.id AND (u.pagado_hasta, u.suspendida_desde, u.reanudada_periodo) IS DISTINCT FROM (r.pagado_hasta, r.suspendida_desde, r.reanudada_periodo);
SQL
  for t in $TABLAS; do
    # `consentimientos_whatsapp` va antes que `avisos_whatsapp`: así su trigger no repite la última decisión.
    # Sin las columnas generadas: Postgres las calcula y no deja escribirlas.
    c=$(psql -X -At -d keyloop_respaldo -c "SELECT string_agg(quote_ident(attname), ', ' ORDER BY attnum) FROM pg_attribute WHERE attrelid = 'public.$t'::regclass AND attnum > 0 AND NOT attisdropped AND attgenerated = ''")
    echo "COPY public.$t ($c) FROM stdin;"
    psql -X -d keyloop_respaldo -c "COPY (SELECT $c FROM public.$t WHERE privada_id = '$PRIVADA') TO STDOUT"
    echo '\.'
  done
  echo 'COMMIT;'
} > /tmp/restaurar-privada.sql
psql -X -q -v ON_ERROR_STOP=1 -d "$BD" -f /tmp/restaurar-privada.sql
echo RESTAURADA
psql -X -v ON_ERROR_STOP=1 -d "$BD" -c "SELECT u.id, u.clave AS casa_en_baja_con_residentes, count(*) AS residentes, c.nombre AS calle, c.clave_corta, c.estado AS calle_estado, o.nombre AS colonia
  FROM public.titulares t JOIN public.unidades u ON u.id = t.unidad_id JOIN public.calles c ON c.id = u.calle_id LEFT JOIN public.colonias o ON o.id = c.colonia_id
  WHERE t.privada_id = '$PRIVADA' AND t.estado = 'activo' AND u.estado = 'baja' GROUP BY u.id, u.clave, c.id, o.id ORDER BY u.clave"
FIN
```

**B. La base completa** (se pierde lo que cualquier privada haya hecho después del respaldo). Con la API detenida:

```bash
: "${PGUSER:?repite los export}" "${BD:?repite los export}" "${PRIVADA:?repite los export}" &&
psql -X -v ON_ERROR_STOP=1 -d postgres -c "ALTER DATABASE \"$BD\" RENAME TO keyloop_reemplazada" -c "ALTER DATABASE keyloop_respaldo RENAME TO \"$BD\"" &&
vacuumdb --analyze-only -d "$BD"
```

El `vacuumdb` va antes de encender la API: una base recién restaurada no tiene estadísticas y las consultas salen lentas. Al terminar, haz el paso 7; en la opción B la
base que sobra es `keyloop_reemplazada`.

## Si se detiene

- **Cuentas de residente:** son de una persona, no de la privada (el mismo celular puede tener casa en otra), y la aceptación del aviso de privacidad es
  evidencia que no se borra. Si es una cuenta de prueba, que se elimine desde la app de residentes y vuelve a contar. Si es real, no limpies.
- **Pagos en línea:** ni el pago, ni sus alertas, devoluciones o aceptación de términos se pueden borrar, y mantienen vivos a su titular y su ticket.
  No quites los triggers: importa en una privada nueva (al crearla se puede copiar la configuración; calles, logo y accesos se capturan de nuevo) y deja la vieja
  como evidencia, con los accesos del personal quitados.
