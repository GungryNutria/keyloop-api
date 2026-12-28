# Regresar de la 041 a 045 y volver a publicar

Si hay que volver a la versión anterior a la 041 (inventario, entregas, facturas, documentos y firmas), esa versión **arranca y trabaja sobre la base ya migrada**: no hay que
deshacer migraciones ni restaurar el respaldo. Pero no conoce el inventario ni las facturas, así que antes de volver a publicar hay que poner la base al día con
`regreso-041-045.sql`. Se corre a mano con `psql`; la API no lo usa.

## Mientras trabaja la versión anterior

Cobros, altas, anulaciones, importaciones, cuota por casa, gastos y reporte del día funcionan, también sobre los tickets de la versión nueva. Ten en cuenta:

| Qué pasa | Qué hacer |
|---|---|
| **Vende un TAG bloqueado** (perdido o robado) sin avisar | Antes de regresar, apunta los bloqueados de Inventario y dale la lista a la caja |
| Lo que entrega o importa no llega al inventario | Lo corrige el script |
| Al anular un ticket con factura, la factura sigue pendiente o hecha | Lo corrige el script. Mientras tanto, no hagas facturas de tickets anulados |
| No tiene facturas, documentos ni firmas | Lo guardado no se pierde: vuelve a verse al publicar otra vez |
| No reactiva con aviso ni omite un TAG cancelado al importar | Evita importar hasta volver a publicar |

## Para regresar

Fuera del horario de caja.

1. Apunta los TAGs bloqueados (Inventario, en cada privada).
2. Pausa la tarea programada `node dist/documentos-borrado.js`: la imagen anterior no la trae y fallaría.
3. Respalda la base (paso 2 de abajo).
4. Apaga la API nueva y publica la imagen anterior. Las variables nuevas pueden quedarse: no las lee.
5. En su log debe decir `Sin migraciones pendientes.` Entra, abre un ticket y haz un cobro.

## Para volver a publicar

Fuera del horario de caja y sin coincidir con el respaldo diario. Los comandos van en la terminal (`bash`) del contenedor de Postgres, con el superusuario de la base:

```bash
export PGUSER="${POSTGRES_USER:-postgres}"
export BD=nombre_de_la_base
```

Si la terminal se reconecta, **repite los `export`**. No recrees el contenedor de la base hasta terminar: lo que está en `/tmp` se pierde.

### 1. Apaga las dos API

La anterior y, si quedó encendida, la nueva; también sus tareas programadas. Comprueba que nadie más usa la base:

```bash
: "${PGUSER:?repite los export}" "${BD:?repite los export}" &&
psql -X -d "$BD" -c "SELECT usename, count(*) FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() GROUP BY 1"
```

Debe salir sin filas. Si sale alguna, algo sigue conectado: no sigas.

### 2. Respalda y prueba el respaldo

Restaurarlo en una base aparte ocupa otro tanto de disco.

```bash
: "${PGUSER:?repite los export}" "${BD:?repite los export}" &&
pg_dump -d "$BD" -Fc -f /tmp/antes-reparar.dump &&
dropdb --if-exists keyloop_respaldo &&
createdb -T template0 -O keyloop_owner keyloop_respaldo &&
pg_restore --exit-on-error -d keyloop_respaldo /tmp/antes-reparar.dump && echo RESPALDO RESTAURADO
```

Sigue solo si sale `RESPALDO RESTAURADO`. Saca una copia del contenedor a un lugar privado: tiene datos personales de todas las privadas; nunca va en el repo ni en un chat.

### 3. Repara

Mete el script al contenedor como `/tmp/regreso-041-045.sql` (igual que en `limpieza-privada.md`, paso 1) y compara su `sha256sum` con el del repo. Pruébalo primero en la copia:

```bash
: "${PGUSER:?repite los export}" "${BD:?repite los export}" &&
psql -X -d keyloop_respaldo -v lista=/tmp/ensayo.csv -f /tmp/regreso-041-045.sql
```

Si termina con `== LISTO`, en la base de verdad:

```bash
: "${PGUSER:?repite los export}" "${BD:?repite los export}" &&
psql -X -d "$BD" -v lista=/tmp/vendidos-bloqueados.csv -f /tmp/regreso-041-045.sql && cat /tmp/vendidos-bloqueados.csv
```

Debe terminar con `== LISTO`. Con cualquier error antes de `COMMIT` no cambió nada; se puede repetir. Si dice `no ve todas las filas`, no estás con el superusuario. Si es `lock timeout`,
algo sigue conectado: vuelve al paso 1. Si falla después de `COMMIT`, al escribir la lista, repítelo con otra ruta en `lista`: sale completa de la bitácora.

Guarda `vendidos-bloqueados.csv`: son los TAGs que se vendieron estando bloqueados, con su privada y si eran perdidos, robados o dañados. Quedan en uso con quien los tiene, y también en la
bitácora (`inventario_tag` / `regreso`).

### 4. Publica de nuevo

Publica la versión nueva con sus variables, incluida `CONFIAR_PROXIES` si los documentos están encendidos. En su log debe decir `Sin migraciones pendientes.` Reactiva las tareas programadas.

### 5. Revisa

- **Inventario:** ningún TAG que tenga alguien sale como Libre o bloqueado. Esto debe dar 0:

  ```bash
  : "${PGUSER:?repite los export}" "${BD:?repite los export}" &&
  psql -X -d "$BD" -c "SELECT count(*) FROM tags g LEFT JOIN inventario_tags i ON i.privada_id = g.privada_id AND i.numero = g.numero WHERE g.asignacion_actual AND i.estado IS DISTINCT FROM 'entregado'"
  ```

- **TAGs de la lista:** revisa uno por uno con la persona que lo tiene. Si de verdad era robado o perdido, cancélalo y bloquéalo otra vez en Inventario.
- **Facturas:** las que salen «Por cancelar» ya se habían hecho y su ticket se anuló: hay que cancelarlas ante el SAT.
- **Caja:** un cobro, su PDF, la venta de un TAG Libre y el reporte del día.
- **Importaciones:** las vistas previas que quedaron sin confirmar, mejor súbelas de nuevo.

### 6. Quita los archivos

Cuando todo esté revisado y la copia externa hecha. Tienen datos personales:

```bash
dropdb keyloop_respaldo
rm -f /tmp/antes-reparar.dump /tmp/regreso-041-045.sql /tmp/ensayo.csv /tmp/vendidos-bloqueados.csv
```

## Si algo sale mal

Con las API apagadas, la base del paso 2 se puede poner en lugar de la actual. Se pierde lo hecho después del respaldo:

```bash
: "${PGUSER:?repite los export}" "${BD:?repite los export}" &&
psql -X -v ON_ERROR_STOP=1 -d postgres -c "ALTER DATABASE \"$BD\" RENAME TO keyloop_reemplazada" -c "ALTER DATABASE keyloop_respaldo RENAME TO \"$BD\"" &&
vacuumdb --analyze-only -d "$BD"
```

Si ya ensayaste la reparación en `keyloop_respaldo`, esa copia ya está reparada. Para tenerla como estaba, créala otra vez desde `/tmp/antes-reparar.dump`.
