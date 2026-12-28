# Regresar de la 041 a 045 y volver a publicar

Si hay que volver a la versión anterior a la 041 (inventario, entregas, facturas, documentos y firmas), esa versión **arranca y trabaja sobre la base ya migrada**: no hay que
deshacer migraciones ni restaurar el respaldo. Pero no conoce el inventario ni las facturas, así que antes de volver a publicar hay que poner la base al día con
`regreso-041-045.sql`. Se corre a mano con `psql`; la API no lo usa.

**El orden importa.** La web nueva manda tickets en $0 (entregas sin cobro) que la API anterior rechaza, así que la web nueva nunca debe quedar con la API anterior:

- para regresar: primero la **web** anterior y después la **API** anterior;
- para volver a publicar: primero la **API** nueva y después la **web** nueva.

## Antes de publicar

De la 041 a la 045 sale en **una sola publicación por repo**: primero la API (`release/041-045`) y, ya encendida, la web. La API con inventario y la web sin él
conviven solo esos minutos, y hay una sola versión anterior a la cual regresar.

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

### Comprueba que las dos imágenes siguen en el registro, y guárdalas

Al publicar una sola vez por repo, la imagen anterior debe seguir en el registro. Compruébalo antes de empezar, desde un equipo con sesión en `ghcr.io` (`docker login ghcr.io`):

```text
docker manifest inspect ghcr.io/gungrynutria/keyloop-api:<commit> > /dev/null && echo ESTÁ LA API
docker manifest inspect ghcr.io/gungrynutria/keyloop-web:<commit> > /dev/null && echo ESTÁ LA WEB
```

Si falta alguna, no empieces. Repite la comprobación después de publicar: `release.yml` conserva solo las últimas 20 versiones y cada publicación usa 3, contando las de `develop`, así que unas
7 publicaciones después, por ejemplo de correcciones, **ya no está**. Por seguridad, guarda las dos y saca la copia del servidor:

```text
docker pull ghcr.io/gungrynutria/keyloop-api:<commit>
docker pull ghcr.io/gungrynutria/keyloop-web:<commit>
docker save -o keyloop-anterior.tar ghcr.io/gungrynutria/keyloop-api:<commit> ghcr.io/gungrynutria/keyloop-web:<commit>
```

### Comprueba en development si basta con cargar la copia

`docker load` deja la imagen en el servidor, pero **puede no bastar**: si Coolify baja la imagen del registro en cada despliegue, la copia del servidor no sirve sola. Pruébalo antes, en
development, con una etiqueta que solo exista en ese servidor:

1. En la terminal del servidor de development:

   ```text
   docker pull ghcr.io/gungrynutria/keyloop-api:develop
   docker tag ghcr.io/gungrynutria/keyloop-api:develop ghcr.io/gungrynutria/keyloop-api:solo-en-el-servidor
   ```

2. En Coolify, en la API de development, cambia la etiqueta a `solo-en-el-servidor` y despliega.
3. Si despliega, usa la copia del servidor: `docker load` basta. Si falla porque no encuentra la imagen (`manifest unknown` o `not found`), la baja del registro: usa la alternativa.
4. Regresa la etiqueta a `develop`, despliega y quita la de prueba: `docker rmi ghcr.io/gungrynutria/keyloop-api:solo-en-el-servidor`.

**La alternativa: volver a subirla al registro** con una etiqueta propia. Pide una sesión en `ghcr.io` con permiso para escribir paquetes:

```text
docker load -i keyloop-anterior.tar
docker tag ghcr.io/gungrynutria/keyloop-api:<commit> ghcr.io/gungrynutria/keyloop-api:antes-041-045
docker tag ghcr.io/gungrynutria/keyloop-web:<commit> ghcr.io/gungrynutria/keyloop-web:antes-041-045
docker push ghcr.io/gungrynutria/keyloop-api:antes-041-045
docker push ghcr.io/gungrynutria/keyloop-web:antes-041-045
```

Súbela justo cuando la necesites: no cuentes con que la limpieza de `release.yml` respete esa etiqueta. Por eso el archivo `keyloop-anterior.tar` se guarda hasta que ya no se piense en regresar.

## Al publicar

1. Integra `release/041-045` a `main` con **merge commit, nunca con squash ni rebase**: así GitHub marca como integrados los PR que contiene, y el historial conserva sus commits.
   `gh pr merge <número> --merge`.
2. Espera a que termine `release.yml` y a que la API responda. Después, la web, igual.
3. **Antes de abrir la caja, registra los bloques de TAGs de cada privada** en Inventario. Los TAGs que ya tiene alguien entran solos, pero ninguno nace Libre: hasta registrar los
   bloques, la caja no puede vender ni reponer un TAG (`TAG_NO_DISPONIBLE`). Revisa cada privada, también las que cobran por casa.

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
usa lo que comprobaste en development: `docker load -i keyloop-anterior.tar` en el servidor, o súbela otra vez y usa la etiqueta `antes-041-045`.

### 1.5 Publica la API anterior

Igual, con `ghcr.io/gungrynutria/keyloop-api:<commit>` (o `antes-041-045`). Las variables nuevas pueden quedarse: no las lee. En su log debe decir `Sin migraciones pendientes.`

Reactiva las tareas programadas, **menos** `node dist/documentos-borrado.js`: la imagen anterior no la trae y fallaría.

### 1.6 Revisa

Entra, abre un ticket, haz un cobro e imprímelo. **No integres nada a `main`, ni en la API ni en la web,** hasta el paso 2.4: cada
publicación vuelve a desplegar y acerca a la imagen anterior a borrarse del registro. Si una etiqueta se quedó en `latest`, además encendería la versión nueva sin reparar la base.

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

Solo después de reparar. En Coolify, regresa la etiqueta de la imagen de la API a la que tenía (`latest`), con sus variables; incluida `CONFIAR_PROXIES` si los documentos están encendidos.

- **Con una corrección** (lo normal, si hubo que regresar): guarda la etiqueta `latest` **sin desplegar todavía**, integra la corrección a `main` con merge commit y espera a que termine
  `release.yml`: construye la imagen, la publica como `latest` y la despliega. Si despliegas antes, enciendes otra vez la versión con el problema; si integras antes de cambiar la etiqueta,
  Coolify vuelve a desplegar la anterior.

  ```text
  gh run list -R GungryNutria/keyloop-api --workflow release.yml --branch main --limit 1 --json headSha,status,conclusion
  ```

  Debe salir el commit de la corrección con `completed` y `success`.
- **Sin corrección:** vuelve a desplegar.

En su log debe decir `Sin migraciones pendientes.` o, si la corrección trae una migración, `Migraciones aplicadas:` con su nombre.

### 2.5 Publica la web nueva

Ya con la API nueva encendida, igual: etiqueta `latest`; si la web también lleva corrección, se integra ahora y se espera su `release.yml`; si no, se vuelve a desplegar. Reactiva todas las
tareas programadas.

### 2.6 Revisa

- **Inventario:** ningún TAG que tenga alguien sale como Libre o bloqueado. Esto debe dar 0:

  ```bash
  : "${PGUSER:?repite los export}" "${BD:?repite los export}" &&
  psql -X -d "$BD" -c "SELECT count(*) FROM tags g LEFT JOIN inventario_tags i ON i.privada_id = g.privada_id AND i.numero = g.numero WHERE g.asignacion_actual AND i.estado IS DISTINCT FROM 'entregado'"
  ```

- **TAGs de la lista:** revisa uno por uno con la persona que lo tiene. Si de verdad era robado o perdido, cancélalo y bloquéalo otra vez en Inventario.
- **Facturas:** las que salen «Por cancelar» ya se habían hecho y su ticket se anuló: hay que cancelarlas ante el SAT.
- **Caja:** un cobro, su PDF, la venta de un TAG Libre, una entrega en $0 y el reporte del día. Si faltaba registrar bloques de TAGs en alguna privada, hazlo antes de abrir la caja.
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
