# Regresar de la 041 a 045 y volver a publicar

Si hay que volver a la versión anterior a la 041 (inventario, entregas, facturas, documentos y firmas), esa versión **arranca y trabaja sobre la base ya migrada**: no hay que
deshacer migraciones ni restaurar el respaldo. Pero no conoce el inventario ni las facturas, así que antes de volver a publicar hay que poner la base al día con
`regreso-041-045.sql`. Se corre a mano con `psql`; la API no lo usa.

**El orden importa.** La web nueva manda tickets en $0 (entregas sin cobro) que la API anterior rechaza, así que la web nueva nunca debe quedar con la API anterior:

- para regresar: primero la **web** anterior y después la **API** anterior;
- para volver a publicar: primero la **API** nueva y después la **web** nueva.

## Antes de publicar

De la 041 a la 045 sale en **una sola publicación por repo**: primero la API (`release/041-045`) y, ya encendida, la web. Así nunca queda la API con inventario y la web sin él más que esos
minutos, y solo hay una versión anterior a la cual regresar.

### Anota a qué versión se regresaría

| | Al escribir esta guía | Anotado justo antes de publicar |
|---|---|---|
| API (`keyloop-api`) | `95ac01aaf72e34eaca911bdd5081b8b1d6eb5f76` | |
| Web (`keyloop-web`) | `94d2fcf4fee2b4a93a78ad586deff3da3e4484ff` | |

La web o la API pueden cambiar antes de publicar: compruébalo justo antes de integrar la publicación a `main` y anótalo en la última columna. Es el commit de la última
publicación que terminó bien:

```text
gh run list -R GungryNutria/keyloop-api --workflow release.yml --branch main --status success --limit 1 --json headSha,createdAt
gh run list -R GungryNutria/keyloop-web --workflow release.yml --branch main --status success --limit 1 --json headSha,createdAt
```

Para comprobar que es la que está corriendo, en la terminal del servidor los dos últimos valores deben ser iguales (y lo mismo con la web):

```text
docker pull ghcr.io/gungrynutria/keyloop-api:<commit>
docker image inspect --format '{{.Id}}' ghcr.io/gungrynutria/keyloop-api:<commit>
docker inspect --format '{{.Image}}' <contenedor-de-la-api>
```

### Guarda las dos imágenes

Con una sola publicación por repo, la imagen anterior sigue en el registro. Pero `release.yml` conserva solo las últimas 20 versiones y cada publicación usa 3, contando las de `develop`:
unas 7 publicaciones después, por ejemplo de correcciones, **ya no está**. Por seguridad, guárdalas antes de empezar y saca la copia del servidor:

```text
docker pull ghcr.io/gungrynutria/keyloop-web:<commit>
docker save -o keyloop-anterior.tar ghcr.io/gungrynutria/keyloop-api:<commit> ghcr.io/gungrynutria/keyloop-web:<commit>
```

## Preparación, para las dos partes

Regresar y volver a publicar se hacen fuera del horario de caja y sin coincidir con el respaldo diario. Los bloques que usan `psql` o `pg_dump` van en la terminal (`bash`) del
contenedor de Postgres, con el superusuario de la base. Cambia el valor de la última línea:

```bash
export PGUSER="${POSTGRES_USER:-postgres}"
export BD=nombre_de_la_base
```

Si la terminal se reconecta, **repite los `export`**: los demás bloques los revisan y, si faltan, se detienen sin hacer nada. No recrees el contenedor de la base a media tarea: lo que
está en `/tmp` se pierde.

Los respaldos tienen datos personales de todas las privadas: guárdalos en un lugar privado, nunca en el repo ni en un chat.

## Parte 1. Regresar

### 1.1 Apunta los TAGs bloqueados

En Inventario, en cada privada, con la versión nueva todavía encendida. La anterior los vende sin avisar: dale la lista a la caja.

### 1.2 Apaga

La API nueva y sus tareas programadas. Desde aquí la caja no funciona hasta el paso 1.5. Comprueba que nadie más usa la base:

```bash
: "${PGUSER:?repite los export}" "${BD:?repite los export}" &&
psql -X -d "$BD" -c "SELECT usename, count(*) FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND backend_type = 'client backend' GROUP BY 1"
```

Debe salir `(0 rows)`. Si sale alguna fila, algo sigue conectado: no sigas.

### 1.3 Respalda

```bash
: "${PGUSER:?repite los export}" "${BD:?repite los export}" &&
pg_dump -d "$BD" -Fc -f /tmp/antes-de-regresar.dump &&
dropdb --if-exists keyloop_antes_de_regresar &&
createdb -T template0 -O keyloop_owner keyloop_antes_de_regresar &&
pg_restore --exit-on-error -d keyloop_antes_de_regresar /tmp/antes-de-regresar.dump && echo RESPALDO RESTAURADO &&
dropdb keyloop_antes_de_regresar && sha256sum /tmp/antes-de-regresar.dump
```

Sigue solo si sale `RESPALDO RESTAURADO`. Probarlo ocupa por un momento otro tanto de disco. Sácalo del contenedor, desde la terminal del servidor, y compara el `sha256sum`:

```text
docker cp <contenedor-de-la-base>:/tmp/antes-de-regresar.dump .
sha256sum antes-de-regresar.dump
```

### 1.4 Publica la web anterior

En Coolify, cambia la etiqueta de la imagen de la web a su commit anotado (`ghcr.io/gungrynutria/keyloop-web:<commit>`) y vuelve a desplegar. Si la imagen ya no está en el registro,
cárgala antes en el servidor desde la copia: `docker load -i keyloop-anterior.tar`.

### 1.5 Publica la API anterior

Igual, con `ghcr.io/gungrynutria/keyloop-api:<commit>`. Las variables nuevas pueden quedarse: no las lee. En su log debe decir `Sin migraciones pendientes.`

Reactiva las tareas programadas, **menos** `node dist/documentos-borrado.js`: la imagen anterior no la trae y fallaría.

### 1.6 Revisa

Entra, abre un ticket, haz un cobro e imprímelo. **No integres nada a `main`, ni en la API ni en la web,** mientras dure el regreso: publicaría la versión nueva sin reparar la base.

### Mientras trabaja la versión anterior

Cobros, altas, anulaciones, importaciones, cuota por casa, gastos y reporte del día funcionan, también sobre los tickets de la versión nueva. Ten en cuenta:

| Qué pasa | Qué hacer |
|---|---|
| **Vende un TAG bloqueado** (perdido, robado o dañado) sin avisar | Que la caja revise la lista del paso 1.1 antes de vender |
| Lo que entrega o importa no llega al inventario | Lo corrige el script |
| Al anular un ticket con factura, la factura sigue pendiente o hecha | Lo corrige el script. Mientras tanto, no hagas facturas de tickets anulados |
| No tiene facturas, documentos ni firmas | Lo guardado no se pierde: vuelve a verse al publicar otra vez |
| Al importar avisa si un TAG cancelado vuelve a servir, pero si se canceló **después** de la vista previa no lo omite: lo reactiva | Confirma cada importación en cuanto revises su vista previa |

## Parte 2. Volver a publicar

Empieza por los `export` de la preparación.

### 2.1 Apaga las dos API

La anterior y, si quedó encendida, la nueva; también las tareas programadas. Comprueba que nadie más usa la base:

```bash
: "${PGUSER:?repite los export}" "${BD:?repite los export}" &&
psql -X -d "$BD" -c "SELECT usename, count(*) FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND backend_type = 'client backend' GROUP BY 1"
```

Debe salir `(0 rows)`. Si sale alguna fila, algo sigue conectado: no sigas.

### 2.2 Respalda y prueba el respaldo

Es otro respaldo, con otro nombre: el de la parte 1 no tiene lo que se cobró desde entonces. La copia restaurada se queda para ensayar.

```bash
: "${PGUSER:?repite los export}" "${BD:?repite los export}" &&
pg_dump -d "$BD" -Fc -f /tmp/antes-de-reparar.dump &&
dropdb --if-exists keyloop_antes_de_reparar &&
createdb -T template0 -O keyloop_owner keyloop_antes_de_reparar &&
pg_restore --exit-on-error -d keyloop_antes_de_reparar /tmp/antes-de-reparar.dump && echo RESPALDO RESTAURADO &&
sha256sum /tmp/antes-de-reparar.dump
```

Sigue solo si sale `RESPALDO RESTAURADO`. Sácalo del contenedor, desde la terminal del servidor, y compara el `sha256sum`:

```text
docker cp <contenedor-de-la-base>:/tmp/antes-de-reparar.dump .
sha256sum antes-de-reparar.dump
```

### 2.3 Repara

Mete el script al contenedor, desde la terminal del servidor, y compara su `sha256sum` con el del repo. Si solo tienes la terminal web, pégalo como en `limpieza-privada.md`, paso 1.

```text
docker cp regreso-041-045.sql <contenedor-de-la-base>:/tmp/regreso-041-045.sql
```

Ensáyalo primero en la copia:

```bash
: "${PGUSER:?repite los export}" "${BD:?repite los export}" &&
psql -X -d keyloop_antes_de_reparar -v lista=/tmp/ensayo.csv -f /tmp/regreso-041-045.sql
```

Si termina con `== LISTO`, en la base de verdad:

```bash
: "${PGUSER:?repite los export}" "${BD:?repite los export}" &&
psql -X -d "$BD" -v lista=/tmp/vendidos-bloqueados.csv -f /tmp/regreso-041-045.sql && cat /tmp/vendidos-bloqueados.csv
```

Debe terminar con `== LISTO` y la lista. Con cualquier error antes de `COMMIT` no cambió nada y se puede repetir:

- `no ve todas las filas`: no estás con el superusuario;
- `lock timeout`: algo sigue conectado, vuelve al paso 2.1;
- después de `COMMIT`, al escribir la lista: repítelo con otra ruta en `lista`; sale completa de la bitácora.

Son los TAGs que se vendieron estando bloqueados, con su privada y si eran perdidos, robados o dañados. Quedan en uso con quien los tiene, y también en la bitácora
(`inventario_tag` / `regreso`). Saca la lista del contenedor:

```text
docker cp <contenedor-de-la-base>:/tmp/vendidos-bloqueados.csv .
```

### 2.4 Publica la API nueva

En Coolify, regresa la etiqueta de la imagen de la API a la que tenía (`latest`) y vuelve a desplegar, con sus variables; incluida `CONFIAR_PROXIES` si los documentos están
encendidos. En su log debe decir `Sin migraciones pendientes.`

### 2.5 Publica la web nueva

Ya con la API nueva encendida: regresa su etiqueta a la que tenía (`latest`) y vuelve a desplegar. Reactiva todas las tareas programadas.

### 2.6 Revisa

- **Inventario:** ningún TAG que tenga alguien sale como Libre o bloqueado. Esto debe dar 0:

  ```bash
  : "${PGUSER:?repite los export}" "${BD:?repite los export}" &&
  psql -X -d "$BD" -c "SELECT count(*) FROM tags g LEFT JOIN inventario_tags i ON i.privada_id = g.privada_id AND i.numero = g.numero WHERE g.asignacion_actual AND i.estado IS DISTINCT FROM 'entregado'"
  ```

- **TAGs de la lista:** revisa uno por uno con la persona que lo tiene. Si de verdad era robado o perdido, cancélalo y bloquéalo otra vez en Inventario.
- **Facturas:** las que salen «Por cancelar» ya se habían hecho y su ticket se anuló: hay que cancelarlas ante el SAT.
- **Caja:** un cobro, su PDF, la venta de un TAG Libre, una entrega en $0 y el reporte del día.
- **Importaciones:** las vistas previas que quedaron sin confirmar, mejor súbelas de nuevo.

### 2.7 Quita los archivos

Cuando todo esté revisado y las copias estén fuera del contenedor. Tienen datos personales:

```bash
dropdb --if-exists keyloop_antes_de_reparar
rm -f /tmp/antes-de-regresar.dump /tmp/antes-de-reparar.dump /tmp/regreso-041-045.sql /tmp/ensayo.csv /tmp/vendidos-bloqueados.csv
```

Borra también las copias que hayan quedado en el servidor por `docker cp`.

## Si algo sale mal al reparar

Se puede volver a como estaba la base en el paso 2.2. **Se pierde todo lo hecho después de ese respaldo.**

**No uses `keyloop_antes_de_reparar` tal como está:** si ya ensayaste, esa copia quedó reparada. Por eso el bloque la crea otra vez desde el archivo. Con las dos API apagadas (paso 2.1):

```bash
: "${PGUSER:?repite los export}" "${BD:?repite los export}" &&
dropdb --if-exists keyloop_antes_de_reparar &&
createdb -T template0 -O keyloop_owner keyloop_antes_de_reparar &&
pg_restore --exit-on-error -d keyloop_antes_de_reparar /tmp/antes-de-reparar.dump && echo RESPALDO RESTAURADO &&
psql -X -v ON_ERROR_STOP=1 -d postgres -c "ALTER DATABASE \"$BD\" RENAME TO keyloop_reemplazada" -c "ALTER DATABASE keyloop_antes_de_reparar RENAME TO \"$BD\"" &&
vacuumdb --analyze-only -d "$BD" && echo BASE RESTAURADA
```

La base queda sin reparar: enciende la API **anterior** o repite desde el paso 2.2, nunca la nueva. Cuando estés seguro de no necesitarla, quita la otra con `dropdb keyloop_reemplazada`.
