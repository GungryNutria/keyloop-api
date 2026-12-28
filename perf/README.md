# Rendimiento (AC-31, RNF-1 a RNF-6, RNF-9)

Mide la API contra el volumen de referencia (6,000 titulares, 15,000 TAGs, 100,000 tickets, todo sintético) con límites de memoria fijos: API de 384 MB y base de 512 MB. Producción le da 2 GB a la API, así que aquí se mide con menos.

```bash
docker network create keyloop-perf
docker run -d --name kl-db --network keyloop-perf --memory=512m --memory-swap=512m -e POSTGRES_PASSWORD=postgres -p 54330:5432 postgres:17 -c shared_buffers=128MB
docker exec kl-db psql -U postgres -c "CREATE ROLE keyloop_owner LOGIN PASSWORD 'owner' CREATEROLE" -c "CREATE ROLE keyloop_app LOGIN PASSWORD 'app'" -c "CREATE DATABASE keyloop OWNER keyloop_owner"

export APP_ENV=development APP_ORIGEN=http://localhost:5173
export DATABASE_URL=postgres://keyloop_app:app@localhost:54330/keyloop DATABASE_URL_MIGRACIONES=postgres://keyloop_owner:owner@localhost:54330/keyloop
npm run db:migrar
npx ts-node --transpile-only scripts/generar-volumen.ts --muestra perf/muestra.json

docker build -f perf/Dockerfile -t keyloop-api-perf .
docker run -d --name kl-api --network keyloop-perf --memory=384m --memory-swap=384m -p 3100:3000 \
  -e APP_ENV=development -e APP_ORIGEN=http://localhost:5173 \
  -e DATABASE_URL=postgres://keyloop_app:app@kl-db:5432/keyloop -e DATABASE_URL_MIGRACIONES=postgres://keyloop_owner:owner@kl-db:5432/keyloop keyloop-api-perf

MUESTRA=perf/muestra.json npx ts-node --transpile-only perf/medir.ts
docker stats --no-stream kl-api kl-db
```

El generador también siembra 3,340 gastos de 2026 y el supervisor `super.volumen`; `medir.ts` mide con él `GET /reportes/cierre` (p95 ≤ 1000 ms), `GET /reportes/cierre/pdf` (≤ 2000 ms) y `GET /cierres/dia` (≤ 500 ms) del día `FECHA_REPORTE` (por omisión `2026-11-30`; spec 012, D-6).

`perf/muestra.json` son ids sintéticos y no se versiona. Tras una carga masiva, el `ANALYZE` (que el autovacuum haría en segundos) lo hace el generador con `DATABASE_URL_MIGRACIONES`.
