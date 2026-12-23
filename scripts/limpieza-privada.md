# Limpiar una privada para importar de nuevo

`limpieza-privada.sql` deja **una** privada sin datos operativos y conserva su configuración. Borra **todos** sus cobros, no solo los de
prueba: si la privada ya cobró de verdad, no lo uses. Se corre a mano con `psql` en la terminal del contenedor de Postgres; la API no lo usa.

## Qué hace con cada tabla

| | Tablas |
|---|---|
| Borra | `titulares`, `unidades`, `vehiculos`, `tags`, `datos_fiscales`, `marbetes`, `marbete_asignaciones`, `tickets`, `ticket_renglones`, `turnos`, `solicitudes`, `solicitudes_factura`, `reembolsos`, `gastos`, `cierres_caja`, `importaciones`, `historial_pagos_importado`, `cargas_panel`, `carga_panel_tags`, `panel_personas`, `proyecciones_historial`, `avisos_whatsapp`, `recordatorios_corridas`, `recordatorios_envios` |
| Conserva | `empresas`, `privadas`, `usuarios`, `usuario_privadas`, `sesiones`, `tarifas`, `promos`, `descuentos`, `ciclos_escolares`, `logos`, `calles`, `series_folio`, `bitacora` |
| Se detiene si hay | `pagos_en_linea`, `pagos_en_linea_devoluciones`, `pagos_en_linea_alertas`, `pagos_terminos_aceptaciones`, tickets en línea, `cuentas_residente` ligadas a la privada |
| No toca (globales) | `cuentas_residente`, `sesiones_residente`, `codigos_residente`, `limites_residente`, `avisos_privacidad_*`, `intentos_acceso`, `pagos_barrido_latido`, `migrations` |

Una migración que agregue una tabla con `privada_id` hace fallar el script hasta que se clasifique en él.

## Efectos que hay que conocer

- **Folios:** no se reinician; el siguiente ticket sigue la numeración, así ningún folio impreso o anotado en la bitácora se repite.
- **Bitácora:** es de solo inserción y se queda completa, incluidos los datos personales que ya tenía en `antes` / `despues`. Sus entradas viejas
  apuntan a registros que ya no existen. El script agrega una entrada `privada` / `limpieza` con los conteos.
- **Caja:** al borrar los cierres, el siguiente vuelve a pedir el saldo inicial.
- **Panel:** se pierde la relación titular → Person ID y la carga anterior, así que la siguiente carga no avisa qué TAGs salen y reutiliza Person ID.
  Si alguna carga ya se subió al panel, descárgala antes, y después reemplaza la lista completa del panel en lugar de agregarle la nueva.
- **WhatsApp:** se borra el consentimiento de cada titular (la decisión queda en la bitácora) y hay que volver a pedirlo.
- **Calles:** las que creó la importación vieja se quedan; las que sobren se dan de baja desde el panel.

## Pasos

Fuera del horario de caja: mientras borra (segundos), las escrituras de **todas** las privadas esperan. En la terminal del contenedor de Postgres (`bash`), con el superusuario de la base. Cambia los valores de las dos últimas líneas.

```bash
export PGUSER="${POSTGRES_USER:-postgres}"
export BD=nombre_de_la_base
export PRIVADA=id-de-la-privada
```

1. **Copia el script** al contenedor como `/tmp/limpieza-privada.sql` y compara su `sha256sum` con el del repo.
2. **Cuenta** (no cambia nada). Revisa el nombre de la privada, que los cobros sean todos de prueba y que los motivos para detenerse estén en 0:

   ```bash
   psql -X -d "$BD" -v privada="$PRIVADA" -f /tmp/limpieza-privada.sql
   ```

3. **Respalda** y comprueba que el archivo se lee. Tiene datos personales: guárdalo fuera del contenedor, en un lugar privado, y nunca en el repo.

   ```bash
   pg_dump -d "$BD" -Fc -f /tmp/antes-limpieza.dump && pg_restore -l /tmp/antes-limpieza.dump | grep -c 'TABLE DATA'
   ```

4. **Borra**. Termina con `== LISTO`; con cualquier error no cambia nada:

   ```bash
   psql -X -d "$BD" -v privada="$PRIVADA" -v confirmar=BORRAR -f /tmp/limpieza-privada.sql
   ```

5. **Verifica**: repite el paso 2; todo lo de "se borra" debe estar en 0. Luego importa desde el panel. El script se puede repetir si hay que reintentar la importación.

## Restaurar

Primero, siempre, el respaldo entra en una base aparte (no toca la actual):

```bash
createdb -T template0 -O keyloop_owner keyloop_respaldo
pg_restore --exit-on-error -d keyloop_respaldo /tmp/antes-limpieza.dump
```

**A. Solo la privada** (lo normal: las demás privadas conservan lo que hayan hecho después). La privada debe estar vacía; si ya se importó algo, repite antes el paso 4.
Va en una transacción:

```bash
bash <<'FIN'
set -euo pipefail
TABLAS="importaciones unidades titulares vehiculos marbetes marbete_asignaciones datos_fiscales gastos cierres_caja turnos tickets tags
  ticket_renglones panel_personas cargas_panel carga_panel_tags proyecciones_historial historial_pagos_importado solicitudes_factura
  solicitudes reembolsos avisos_whatsapp recordatorios_corridas recordatorios_envios"
{
  echo 'BEGIN;'
  for t in $TABLAS; do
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
FIN
```

**B. La base completa** (se pierde lo que cualquier privada haya hecho después del respaldo). Con la API detenida:

```bash
psql -X -v ON_ERROR_STOP=1 -d postgres -c "ALTER DATABASE \"$BD\" RENAME TO keyloop_reemplazada" -c "ALTER DATABASE keyloop_respaldo RENAME TO \"$BD\""
```

Al terminar, borra `/tmp/antes-limpieza.dump`, `/tmp/restaurar-privada.sql` y la base que sobre: tienen datos personales.

## Si se detiene

- **Cuentas de residente:** son de una persona, no de la privada (el mismo celular puede tener casa en otra), y la aceptación del aviso de privacidad es
  evidencia que no se borra. Si es una cuenta de prueba, que se elimine desde la app de residentes y vuelve a contar. Si es real, no limpies.
- **Pagos en línea:** ni el pago, ni sus alertas, devoluciones o aceptación de términos se pueden borrar, y mantienen vivos a su titular y su ticket.
  No quites los triggers: importa en una privada nueva (al crearla se puede copiar la configuración; calles, logo y accesos se capturan de nuevo) y deja la vieja
  como evidencia, con los accesos del personal quitados.
