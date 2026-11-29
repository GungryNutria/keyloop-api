# keyloop-api

Keyloop: API (NestJS + PostgreSQL) para cobro y control de accesos por TAG en privadas.

Este repo nunca lleva datos reales de personas: las pruebas y los ejemplos usan el escenario ficticio F1.

## Requisitos

- Node 24 y npm.
- PostgreSQL 17 para las migraciones y las pruebas de integración (con Docker se levanta solo).

## Cómo correr

```bash
npm ci
cp .env.example .env     # ajusta los valores de desarrollo
npm run dev              # http://localhost:3000/api/health
```

Las rutas de negocio viven bajo `/api/v1`; `GET /api/health` queda fuera de la versión.

## Variables de entorno

| Variable | Uso |
|---|---|
| `APP_ENV` | `development`, `test` o `production` |
| `DATABASE_URL` | conexión de la app (rol `keyloop_app`) |
| `DATABASE_URL_MIGRACIONES` | conexión de migraciones (rol dueño `keyloop_owner`) |
| `APP_ORIGEN` | origen permitido de la web, sin ruta |
| `PORT` | opcional, 3000 por omisión |
| `KEYLOOP_HOY` | opcional, `AAAA-MM-DD` para pruebas; se ignora con `APP_ENV=production` |
| `RESIDENTES_HABILITADO` | opcional, `true` enciende `/api/v1/residente/*` (app de residentes, spec 002); apagado por omisión, y con `APP_ENV=production` la API no arranca si es `true` (404 en producción) |
| `CODIGO_MODO` | opcional, `registro` (único valor del PoC): el código de 6 dígitos va al log de la API con el correo enmascarado. Con `APP_ENV=production` la API no arranca si es `registro` |
| `CONFIAR_PROXIES` | opcional, saltos de proxy de confianza para leer la IP real (límites de residente); 0 por omisión, 2 en dev detrás de Traefik y nginx |

La configuración se valida al arrancar y falla con todos los problemas juntos. `.env*` está en `.gitignore`; solo se versiona `.env.example`.

## Scripts

| Script | Qué hace |
|---|---|
| `npm run lint` | ESLint, con las reglas de arquitectura (abajo) |
| `npm run typecheck` | `tsc --noEmit` |
| `npm test` | pruebas unitarias y de módulo (`src/**/*.spec.ts`), sin base de datos |
| `npm run test:cobertura` | igual, con cobertura; falla si `src/core` baja de 95 % |
| `npm run test:integracion` | pruebas con Postgres 17 como `keyloop_app` (`test/**/*.e2e-spec.ts`; corre con `--experimental-vm-modules` porque PDFKit usa módulos ESM): levanta un contenedor con Docker, o usa `TEST_PG_ADMIN_URL` si ya hay un servidor (CI) |
| `npm run build` | compila a `dist/` |
| `npm run migracion:generar -- src/db/migraciones/<nombre>` | genera una migración TypeORM |
| `npm run migracion:crear -- src/db/migraciones/<nombre>` | crea una migración vacía |
| `npm run db:migrar` | aplica las migraciones con `DATABASE_URL_MIGRACIONES` |
| `npm run sembrar:f1` | siembra el escenario ficticio F1 con `DATABASE_URL` (rol de la app), con ts-node (desarrollo); se niega con `APP_ENV=production` |
| `npm run sembrar:f1:dist` | lo mismo con el archivo compilado `dist/sembrar-f1.js`, sin ts-node (así corre dentro de la imagen) |
| `npm run sembrar:f1r` / `sembrar:f1r:dist` | agrega a una base que ya tiene F1 la extensión ficticia F1-R de la app de residentes (spec 002): correos de María (`maria.ejemplo@example.com`, cuenta con contraseña `demo-f1r-no-real`) y de Ana (`ana.prueba@example.com`, sin cuenta: se activa con código), los TAGs `10000005` y `10000006`, y el vehículo "Sedán Demo" sin placas. Se puede repetir sin duplicar; se niega con `APP_ENV=production` |

`synchronize` es siempre `false`: el esquema solo cambia con migraciones.

## Reglas de arquitectura (ESLint)

- **Núcleo puro.** `src/core/` solo importa archivos de `src/core/`: nada de `pg`, `typeorm`, `@nestjs/*`, `node:*`, red, `process` ni otras capas.
- **Una sola vía a la base.** Fuera de `src/db/` no se usan `@InjectRepository`, `@InjectDataSource`, `@InjectEntityManager`, `dataSource.manager` ni `dataSource.query`: usarían una conexión sin el contexto de aislamiento por request.

## Formato de errores

Toda respuesta de error es `{ codigo, mensaje, campos?, detalles? }`, con `mensaje` en español. Para errores de negocio, lanza `ErrorApi(estado, codigo, mensaje, { campos?, detalles? })` (`src/comun/error-api.ts`).

## Base de datos

- **Roles.** `keyloop_owner` es dueño de la base y de las tablas, y corre las migraciones (`DATABASE_URL_MIGRACIONES`). `keyloop_app` es el rol de la API (`DATABASE_URL`): sin `BYPASSRLS`, sin `DELETE` (salvo sesiones, asignaciones de usuario y logos) y con solo `SELECT` e `INSERT` en `bitacora`. La migración de seguridad crea `keyloop_app` sin `LOGIN` si falta; quien despliega le pone la contraseña con `ALTER ROLE keyloop_app LOGIN PASSWORD ...`. `keyloop_owner` debe existir antes.
- **Aislamiento (ADR 0002).** Toda tabla tiene `ENABLE` y `FORCE ROW LEVEL SECURITY` con políticas `TO keyloop_app` sobre `app.empresa_id`, `app.privadas` y `app.rol`. Sin contexto, todo `SELECT` devuelve 0 filas. `src/db/contexto.ts` (`conContexto`) pone el contexto con `set_config(..., true)` dentro de una transacción.
- **Migraciones** (`src/db/migraciones/`): `tablas` (generada por TypeORM desde las entidades), `restricciones` (llaves compuestas, CHECKs e índices, escrita a mano) y `seguridad` (RLS, bitácora, funciones SQL, escrita a mano).
- **Ojo con `migracion:generar`.** TypeORM no conoce las llaves compuestas, los CHECKs ni los índices especiales de las migraciones manuales, así que cualquier migración generada traerá `DROP CONSTRAINT` y `DROP INDEX` de ellos: bórralos del archivo generado y conserva solo lo que corresponda a tus entidades nuevas. Una tabla nueva también necesita su `GRANT`, su política de RLS y sus llaves en una migración manual.
- **Funciones SQL.** `estado_cobranza(...)` equivale a `src/core/estado-cobranza.ts` (la prueba `estado-cobranza.e2e-spec.ts` compara más de 20,000 combinaciones). `copiar_configuracion(origen, destino)` copia la configuración dentro de una empresa.
- **Pendiente para T-5.** `usuarios`, `sesiones` e `intentos_acceso` se consultan antes de tener contexto (entrar): con RLS forzado necesitan funciones `SECURITY DEFINER` o equivalentes. `intentos_acceso` no tiene política: la app no ve nada hasta entonces.

## Despliegue (runbook, T-14)

Marcas: **[hecho T-14 (1)]** verificado en local con Docker; **[T-14 (2)]** crear en Coolify; **[T-14 (3)]** verificar en Coolify. Hasta que se hagan, lo marcado no está verificado.

### Imágenes [hecho T-14 (1)]

- `Dockerfile` (esta API): `node:24-alpine`, build con `npm run build`, solo dependencias de producción, usuario `node` (no root) y `HEALTHCHECK` a `GET /api/health`. Arranca con `node dist/migrar.js && node dist/main.js`: `src/migrar.ts` corre las migraciones pendientes con `DATABASE_URL_MIGRACIONES` (rol dueño) y termina; si falla, el contenedor no arranca.
- PDFKit y fontkit funcionan en la imagen con Node 24 sin banderas (el PDF del ticket se generó dentro del contenedor).
- `keyloop-web` tiene su `Dockerfile` (build de Vite + `nginx:1.29-alpine`) y recibe `API_INTERNA`.
- Medido en local: API 103 MB comprimida (520 MB en disco), web 26 MB (94 MB en disco). En reposo: API 143 MiB de 384, web 12 MiB de 64.

### Variables

| Recurso | Variable | Valor |
|---|---|---|
| `keyloop-api` | `APP_ENV` | `production` |
| `keyloop-api` | `DATABASE_URL` | `postgres://keyloop_app:<clave-app>@keyloop-db:5432/keyloop` (secreto) |
| `keyloop-api` | `DATABASE_URL_MIGRACIONES` | `postgres://keyloop_owner:<clave-dueño>@keyloop-db:5432/keyloop` (secreto) |
| `keyloop-api` | `APP_ORIGEN` | `https://keyloop.mejsoftware.com` |
| `keyloop-web` | `API_INTERNA` | `http://keyloop-api:3000` |

El host de la base (`keyloop-db`) es el nombre del recurso en la red de Coolify; ajústalo al que muestre Coolify. Las claves las genera quien despliega y van solo en las variables de Coolify, nunca en el repo ni en el chat. Con `APP_ENV=production` la API no publica OpenAPI y `sembrar:f1` se niega a correr.

**Datos de demostración (staging o desarrollo, nunca producción).** La imagen trae la siembra F1 compilada: dentro del contenedor, con `APP_ENV` distinto de `production` (p. ej. `staging`), `node dist/sembrar-f1.js` crea las empresas, privadas, usuarios y TAGs ficticios de F1 (contraseña `demo-f1-no-real`). Con `APP_ENV=production` termina con error y no escribe nada.

### Recursos de Coolify [T-14 (2)]

| Recurso | Configuración |
|---|---|
| `keyloop-db` | Postgres 17, sin puerto público, 512 MB, respaldo diario (T-16) |
| `keyloop-api` | imagen `ghcr.io/gungrynutria/keyloop-api` (o build desde el repo), **sin dominio**, puerto 3000, 384 MB, healthcheck `/api/health` |
| `keyloop-web` | imagen `ghcr.io/gungrynutria/keyloop-web`, dominio `https://keyloop.mejsoftware.com`, 64 MB |

DNS: `keyloop.mejsoftware.com` ya resuelve a `192.99.154.142` (registro comodín en GoDaddy; anotado el 2026-11-27). No se tocan recursos de tropical-vitamin ni del privada-hub legado.

### Orden de despliegue

1. **Base (una sola vez) [T-14 (2)].** Con el superusuario de `keyloop-db`: `CREATE ROLE keyloop_owner LOGIN PASSWORD '...' CREATEROLE; CREATE ROLE keyloop_app LOGIN PASSWORD '...'; CREATE DATABASE keyloop OWNER keyloop_owner;` (es lo mismo que hace `test/global-setup.ts`). La migración `seguridad` usa el `keyloop_app` ya creado y le da sus permisos.
2. Subir `keyloop-api` con sus variables. Al arrancar migra y levanta; el recurso queda sano cuando el healthcheck da 200.
   - **Healthcheck sin curl.** La imagen (`node:24-alpine`) no trae `curl`; el `HEALTHCHECK` del `Dockerfile` usa `wget` de BusyBox: `wget -q -O /dev/null http://127.0.0.1:3000/api/health`. El healthcheck que se configure en Coolify (recurso `keyloop-api`) debe usar **el mismo comando** (o `node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"`), nunca `curl`.
3. Subir `keyloop-web` con `API_INTERNA`. Arranca aunque la API no exista (responde 502 en `/api/` hasta que aparezca).
4. Primer usuario: el operador de la plataforma se crea una sola vez dentro del contenedor de la API (terminal de Coolify) con `OPERADOR_USUARIO=... OPERADOR_CONTRASENA=... node dist/crear-operador.js` (opcional `OPERADOR_NOMBRE`; contraseña de 12+ caracteres, idempotente; usa `DATABASE_URL_MIGRACIONES`). Las variables se escriben en esa terminal, nunca en el repo ni en el chat. La empresa INOVACCESS y su administrador los da de alta el operador desde la UI (AC-2).
5. Verificar: `curl https://keyloop.mejsoftware.com/api/health` da 200; el puerto 3000 de la API no responde desde fuera; el certificado es válido [T-14 (3)].
6. **Red interna [T-14 (3)].** TODO: Verify en Coolify 4.7.6 que la web llega a `http://keyloop-api:3000`. Si no, plan B: `api.keyloop.mejsoftware.com` con CORS cerrado al origen web y cookie con `Domain=keyloop.mejsoftware.com` (cambia la cookie `__Host-`; requiere cambio de código).

Cada despliegue con migración: respaldo manual de `keyloop-db` antes (paso del runbook de respaldos, T-16).

### Rollback

- **Solo código:** en Coolify, volver a desplegar la imagen anterior (`:<sha>` previo de GHCR). Si la versión nueva no migró nada, es todo.
- **Con migración:** las migraciones de TypeORM tienen `down`, pero con datos de caja la vía segura es restaurar el respaldo tomado antes del despliegue (T-16) y desplegar la imagen anterior. No ejecutes `down` a mano sobre datos reales sin respaldo.
- **La migración falla al arrancar:** el contenedor sale con error y Coolify conserva la versión anterior; revisa los logs, corrige y vuelve a desplegar.

### Verificación local (T-14 (1))

`docker compose` temporal (Postgres 17 + API + web, fuera del repo): migraciones aplicadas (6), `GET /api/health` 200 por el nginx, login de `caja.norte` de F1, ticket creado y su PDF (`application/pdf`, `%PDF-1.3`) y la API corre como `uid=1000(node)`.
