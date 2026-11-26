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
| `npm run sembrar:f1` | siembra el escenario ficticio F1 con `DATABASE_URL` (rol de la app); se niega con `APP_ENV=production` |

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
