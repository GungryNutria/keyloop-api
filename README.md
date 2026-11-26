# keyloop-api

Keyloop: API (NestJS + PostgreSQL) para cobro y control de accesos por TAG en privadas.

Este repo nunca lleva datos reales de personas: las pruebas y los ejemplos usan el escenario ficticio F1.

## Requisitos

- Node 24 y npm.
- PostgreSQL 17 (desde la tarea T-4; la base de T-1 todavía no se usa en la app).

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
| `npm run test:integracion` | pruebas con Postgres (`test/**/*.e2e-spec.ts`) |
| `npm run build` | compila a `dist/` |
| `npm run migracion:generar -- src/db/migraciones/<nombre>` | genera una migración TypeORM |
| `npm run migracion:crear -- src/db/migraciones/<nombre>` | crea una migración vacía |
| `npm run db:migrar` | aplica las migraciones con `DATABASE_URL_MIGRACIONES` |
| `npm run sembrar:f1` | siembra el escenario F1; se niega con `APP_ENV=production` (se implementa en T-4) |

`synchronize` es siempre `false`: el esquema solo cambia con migraciones.

## Reglas de arquitectura (ESLint)

- **Núcleo puro.** `src/core/` solo importa archivos de `src/core/`: nada de `pg`, `typeorm`, `@nestjs/*`, `node:*`, red, `process` ni otras capas.
- **Una sola vía a la base.** Fuera de `src/db/` no se usan `@InjectRepository`, `@InjectDataSource`, `@InjectEntityManager`, `dataSource.manager` ni `dataSource.query`: usarían una conexión sin el contexto de aislamiento por request.

## Formato de errores

Toda respuesta de error es `{ codigo, mensaje, campos?, detalles? }`, con `mensaje` en español. Para errores de negocio, lanza `ErrorApi(estado, codigo, mensaje, { campos?, detalles? })` (`src/comun/error-api.ts`).
