# AGENTS.md

## Purpose
API REST (NestJS 11 + TypeORM 0.3 + PostgreSQL 17 con RLS) de Keyloop: cobro de cuotas y control de accesos por TAG en privadas. Es dueña del contrato `openapi.json` con el que `keyloop-web` genera sus tipos.

## Repo map
- `src/core/` — dominio puro (dinero, meses, precios, matriz de permisos, ticket); sin I/O.
- `src/modulos/<dominio>/` — controller + dto + service por dominio (Nest).
- `src/db/` — entidades, contexto RLS (`conContexto`), acceso a la base y `migraciones/`.
- `src/comun/` — config (validación de env), guards, sesión, `ErrorApi`, OpenAPI.
- `src/migrar.ts`, `arranque.ts`, `sembrar-f1*.ts`, `openapi.ts` — CLIs compiladas a `dist/`.
- `test/` — integración `*.e2e-spec.ts` contra Postgres real (`arnes.ts`, `global-setup.ts`).
- `scripts/`, `perf/` — convertidor InnovAccess, generador de volumen y medición de rendimiento.

## Commands
- Install: `npm ci` con Node >=24 (copia `.env.example` a `.env` para `dev`).
- Build: `npm run build`
- Lint / tipos: `npm run lint` · `npm run typecheck`
- Test (targeted): `npx jest <ruta-o-patrón>` (unitarias, sin base)
- Test (full unit): `npm test` · cobertura: `npm run test:cobertura` (falla si `src/core` < 95 %)
- Integración: `npm run build && npm run test:integracion` (Docker con Postgres 17, o `TEST_PG_ADMIN_URL`)
- Migraciones: `npm run db:migrar` · `npm run migracion:generar|migracion:crear -- src/db/migraciones/<nombre>`
- Contrato: `npm run openapi:generar` (reescribe `openapi.json`)

## Required checks
| Check | CI job | Local command | Owner |
|---|---|---|---|
| lint, tipos, unitarias, build, openapi | `calidad` | `npm run lint && npm run typecheck && npm test && npm run build && npm run openapi:generar && git diff --exit-code openapi.json` | specialist |
| integración (Postgres 17) | `integracion` | `npm run build && npm run test:integracion` | Tester |
| secretos en historial | `gitleaks` | n/a | CI-only |
| rendimiento p95 (API 384 MB, base 512 MB; solo PR a main y workflow_dispatch) | `p95` (`perf.yml`) | `perf/README.md` (requiere Docker) | CI-only |

## Conventions
- Capas forzadas por ESLint: `src/core` solo importa archivos de `src/core` (sin `process`, `fetch`, Nest ni pg). Fuera de `src/db` están prohibidos `@InjectRepository`, `@InjectDataSource`, `@InjectEntityManager`, `getRepositoryToken` y `dataSource.query/manager`: todo acceso pasa por `src/db` con contexto RLS.
- Errores siempre `{ codigo, mensaje, campos?, detalles? }`, `mensaje` en español; los de negocio con `ErrorApi(estado, codigo, mensaje, …)`.
- `synchronize` es `false`: el esquema cambia solo por migraciones `src/db/migraciones/<timestamp>-<slug>.ts`.
- Una migración que transforma datos lleva su `test/migracion-*.e2e-spec.ts`.
- Código, nombres, commits y docs en español. Commits Conventional Commits (`feat(...)`, `fix(...)`, a veces con gitmoji). PR a `develop`; `develop` → `main` por PR.

## Gotchas
- `migracion:generar` no conoce llaves compuestas, CHECKs ni índices de las migraciones manuales y emite `DROP CONSTRAINT`/`DROP INDEX` de ellos → Do instead: bórralos del archivo generado y deja solo lo de tus entidades.
- Una tabla nueva queda invisible o inaccesible para la app (RLS forzado, rol `keyloop_app` sin permisos) o visible para el rol residente → Do instead: en una migración manual agrega `ENABLE`+`FORCE ROW LEVEL SECURITY`, su política `TO keyloop_app`, las 4 `residente_*` AS RESTRICTIVE con `NOT app_es_residente()` (patrón `1795733700000-residentes.ts`), sus `GRANT` y sus llaves, y agrégala a `vacias` en `test/residente-aislamiento.e2e-spec.ts`.
- `keyloop_app` no tiene `DELETE` (salvo sesiones, asignaciones de usuario y logos) y solo `SELECT`/`INSERT` en `bitacora` → Do instead: no asumas `DELETE`; si de verdad hace falta, concédelo explícitamente en una migración manual.
- Cambiar un DTO o controller cambia el contrato y `calidad` falla (`git diff --exit-code openapi.json`) si `openapi.json` no se regeneró → Do instead: corre `npm run openapi:generar`, commitea `openapi.json` en el mismo cambio y avisa a `keyloop-web` para regenerar sus tipos.
- El plugin de @nestjs/swagger omite **la propiedad entera** de `openapi.json`, sin aviso, si un validador recibe un negativo no literal (`@Min(-Number.MAX_SAFE_INTEGER)`), y un `@Post` con `@ApiOkResponse` sin `@HttpCode(200)` publica 200 aunque responde 201 → Do instead: pasa los negativos como constante con nombre (`MIN_CENTAVOS_CON_SIGNO` en `cierres.dto.ts`), usa `@ApiCreatedResponse` en los POST sin `@HttpCode` (los campos omitidos los detecta `src/comun/openapi-contrato.spec.ts`, DTO validados vs `openapi.json` commiteado; los códigos no).
- Un DTO con literal único (`motivo!: 'X'`) sale en openapi como `string` → Do instead: `@ApiProperty({ enum: ['X'] })`.
- `test/pdf.e2e-spec.ts` RNF-4 (<300 ms) puede fallar por ruido del runner → Do instead: relanzar el job antes de investigar; si se repite, revisar el renderizador de tickets.
- Un único parcial (p. ej. `calles_nombre_uq ... WHERE estado = 'activa'`) hace fallar `ON CONFLICT (cols)` sin su predicado ("no unique or exclusion constraint matching") → Do instead: pasa `orUpdate(cols, conflicto, { indexPredicate: "estado = 'activa'" })` o `ON CONFLICT (...) WHERE <predicado>`.
- Migración nueva ⇒ regístrala en las listas explícitas de `test/global-setup.ts`, `test/arranque.e2e-spec.ts` y `test/sembrar-f1.e2e-spec.ts` (si falta, toda la integración cae: las entidades mapean columnas inexistentes) → Do instead: agrega la clase (import + lista, en orden) a las tres en el mismo cambio.
- `test/migracion-empresa-unica.e2e-spec.ts` levanta la app actual sobre el esquema de 1795734000000 → si una migración nueva agrega columnas a tablas que esa prueba lee (bitácora, usuarios, sesiones), agrégalas a mano en la prueba (`ADD COLUMN IF NOT EXISTS`).
- Una migración que escribe en la bitácora no tiene usuario (antes firmaba "el primer administrador", `1795734200000-telefono-provisional.ts`) → Do instead: `usuario_id` NULL y `autor_sistema = 'migracion'` (spec 017; `bitacora_autor_ck` pide exactamente uno de usuario, cuenta de residente o sistema); la API lo expone como `autor: 'sistema'` (`autorBitacora` en `modulos/bitacora/bitacora.service.ts`). Ver `1797275800000-fin-sacado.ts`.
- `test:integracion` usa `dist/` y `nest build` borra `dist/` (`deleteOutDir`); compilar en paralelo rompe pruebas a la mitad → Do instead: `npm run build` antes de `npm run test:integracion`.
- Los ids `alta:<i>` de la vista previa nunca salen en respuestas ni en `detalles` de error → Do instead: tradúcelos a `tagIndiceAlta` (como `vista()` y `calcular()` en `cobro.service.ts`).
- El contenedor corre las migraciones al arrancar (`node dist/migrar.js && node dist/main.js`); si una falla, la API no arranca → Do instead: prueba toda migración con `test:integracion` antes de mergear.
- Un INSERT con FK a `titulares` (tickets, tags) toma FOR KEY SHARE, que choca con FOR UPDATE del titular → Do instead: bloquea siempre el titular antes que sus TAGs (FOR SHARE para leer `tipo` en cobro y alta de TAG; FOR UPDATE en conversión) y los TAGs con `ORDER BY id`.
- Orden global de candados (specs 008 y 009); tomarlos en otro orden da deadlock (40P01) o deja colar un alta en una calle en baja → Do instead: privada (FOR SHARE; FOR NO KEY UPDATE al cambiar modalidad) → {calle FOR UPDATE ordenadas por id} / titular → unidad (FOR NO KEY UPDATE, o FOR SHARE) → TAGs ORDER BY id; nadie toma la privada después de titular o unidad; FOR UPDATE choca con el FOR KEY SHARE de las FK. Mover unidades o dar de baja una calle bloquea las calles FOR UPDATE por id y luego las unidades FOR UPDATE por id; editar una calle la bloquea FOR UPDATE antes de contar sus unidades; el alta de unidad lee la calle FOR SHARE (`UnidadesService.datos()`). El upsert de calles de la importación va en orden de archivo y puede dar 40P01 contra una transferencia (raro).
- El cierre de caja (spec 011) serializa el dinero del día con el candado consultivo `cierre:` (`LLAVE_CANDADO_CIERRE` en `modulos/gastos/cierre-del-dia.ts`); tomarlo después de un bloqueo de fila puede dar deadlock (40P01) contra un cierre o un ajuste → Do instead: el candado `cierre:` va antes de cualquier bloqueo de fila, incluida la privada FOR SHARE: compartido en el alta de gasto (`candadoCierreCompartido`), exclusivo al cerrar y al ajustar el saldo (`candadoCierreExclusivo`; `aprobar()` lo toma antes del FOR UPDATE de una solicitud `cierre_ajuste`). Los cobros no lo toman: lo que entra tras el snapshot sale como movimiento posterior.
- El periodo de cobro se ancla a `privadas.dia_inicio_periodo` = D (spec 007, D-7/D-8) y el corte a `privadas.dias_para_pagar` = N (spec 017, D-1; D + N ≤ 28): el periodo inicia el día D, lo pagado cubre hasta el día D del mes siguiente, inclusive (`venceEl` = cobertura, hoy − `desfaseVencimiento(D)`, decide OK/AVISAR), y el paso a SUSPENDER se decide en hoy − `desfaseCorte(D, N)` = D + N (`atrasoAlCorte`; `suspendeEl` = día del corte); la ventana D + 1 .. D + N es MOROSO y sigue en la carga. La sobrecarga SQL `estado_cobranza(..., dia, dias_pagar)` de 7 argumentos lo replica; las de 6 y 5 son oráculos intactos → Do instead: en código nuevo usa la de 7 argumentos y pasa `diaInicio` y `diasParaPagar` en todo consumidor; cambia core y SQL juntos (migración nueva) y corre `test/estado-cobranza.e2e-spec.ts` (equivalencia en la malla) y `test/dias-para-pagar.e2e-spec.ts`; la regla D + N ≤ 28 (`diasParaPagarValidos`) y `corteDelPeriodo` viven en `src/core` (matriz de bordes en `core/dias-para-pagar.spec.ts`), y el 23514 de `privadas_dias_para_pagar_ck` sale como 400 por `CHECKS_DE_VALIDACION` en `comun/filtro-errores.ts` (un CHECK nuevo que sea dato del cliente va ahí; los demás siguen en 500).
- Si cambia `atrasoAlCorte` o `estado_cobranza`, cambia también `src/modulos/busqueda/suspension-sql.ts`; su prueba de equivalencia está en `test/suspension.e2e-spec.ts` y solo corre en `integracion`.
- El ValidationPipe global ignora los `message` de class-validator (siempre "El campo X no es válido.") → Do instead: para un texto propio usa `{ context: { mensaje } }` en el decorador (ver `diaInicioPeriodo`).
- En una privada `por_unidad` (spec 008) la fuente de verdad es `unidades.pagado_hasta` y `tags.pagado_hasta` es su espejo: escribir el TAG directo deja la casa dispareja y la carga al panel mal → Do instead: todo escritor de `tags.pagado_hasta` en `por_unidad` pasa por `espejarCasa` (`modulos/unidades/casa.ts`) en la misma transacción, con el orden global de candados (la privada FOR SHARE vía `modalidadBloqueada` es el primer bloqueo de cobrar, anular, convertir tipo, cambiar de casa e importar; la unidad va FOR NO KEY UPDATE al cobrar/anular y FOR SHARE al convertir/cambiar de casa); `espejarCasa` no escribe si la privada no es `por_unidad` (el cambio a `por_unidad` escribe la modalidad antes de inicializar las casas); la regla de "TAG cubierto" vive en `core/casa.ts#cubiertoPorCasa` y en el SQL `CUBIERTOS` (cambian juntas); `test/cobro-por-casa.e2e-spec.ts` revisa `desincronizados() = 0`.
- Filtrar "el día" con `creado_en::date` o `(creado_en AT TIME ZONE tz)::date` usa la zona del servidor o deja sin índice la consulta → Do instead: aplica la zona a los límites, `creado_en >= (dia::timestamp AT TIME ZONE tz) AND creado_en < ((dia+1)::timestamp AT TIME ZONE tz)` con `privadas.zona_horaria`, y saca "hoy" de `hoyEnZona` (ver `gastos.service.ts#listar`).
- Un `*.spec.ts` que importa pdfkit no carga con `npm test` (fontkit es ESM: "Must use import to load ES Module") → Do instead: pon esas pruebas en `test/*.e2e-spec.ts` (la integración corre con `--experimental-vm-modules`); en local, sin Postgres, córrelas con un config de jest sin `globalSetup`.
- En pdfkit, `doc.text(t, x, y, { width, lineBreak: false })` igual pasa por el LineWrapper (parte la línea y, sin `height`, salta de página al pasar `maxY`) → Do instead: una línea sin `width` (alineada a mano con `widthOfString`) o `width` + `height` + `ellipsis`; el pie va con `page.margins.bottom = 0` (ver `reportes/pdf/renderizador.ts`).
- La confirmación de una importación con hoja `Historial` (spec 015, ~150k celdas) escribe el historial al final, ordenado por `tag_id` y `mes`, y su FK a `tags` toma FOR KEY SHARE: los cobros (TAGs FOR UPDATE) esperan a que termine → Do instead: no adelantes el historial ni lo escribas en orden de archivo; confirma las importaciones grandes fuera del horario de caja.
- `historial_pagos_importado` no tiene `DELETE` (spec 015, D-2): reimportar deja en 0 la celda retirada, y lo importado del mes de arranque en adelante lo cubren los tickets → Do instead: todo lector filtra `meses_pagados > 0` y aplica el corte por arranque, o mejor usa `pagosPorPeriodo` (`modulos/importacion/historial-pagos.ts`); Y, la mezcla de métodos y los totales de 011/012 nunca lo leen.
- El PDF de un ticket debe reimprimirse idéntico: nada del PDF puede salir de la configuración actual de la privada → Do instead: congela en `tickets` lo que el PDF necesite (como `tickets.dia_inicio_periodo`).
- Una acción nueva en `core/matriz.ts` sin su ruta en `RUTAS` de `test/permisos.e2e-spec.ts` deja el permiso sin probar para los 3 roles (AC-56 solo revisa las rutas listadas) → Do instead: agrega la ruta (de preferencia una que no escriba) y sube el conteo de `matriz-metodos.spec.ts`.
- La proyección (spec 014) evaluando `estado_cobranza` de hoy deja Z(M) en 0: a mitad del periodo quien debe M ya es MOROSO; y en `por_unidad` `pagosPorPeriodo` (015) no trae `cuota_unidad` → Do instead: fija la cohorte al inicio de M con el `pagado_hasta_anterior` del primer renglón de servicio vigente en la ventana de M (`proyecciones/consultas.ts`, `clasificarCohorte`) y lee la serie por casa con `seriePorCasa`.
- `arr.push(...otra)` (o `fn(...arr)`) con unos 120k elementos o más revienta la pila (`RangeError: Maximum call stack size exceeded`) y solo aparece con volumen real (SCRUM-36: `unirHistorial` con 6,000 TAGs que pagan mensual en menos de 2 años) → Do instead: `for (const x of otra) arr.push(x)`.
- `core/proyeccion.ts` corre la máquina de estados unas N × 13 orígenes × K estados; una búsqueda lineal, una copia o un snapshot por mes ahí dentro vuelven cuadrático el endpoint (SCRUM-36), y reordenar sumas cambia flotantes y centavos → Do instead: usa índices O(1) que conserven el orden de inserción y de suma (`Acumulador`); cada estructura nueva (prefijo, índice, recorte de ventana) necesita en `proyeccion.spec.ts` un test que mate su mutante (p. ej. el atípico "alguna vez" fuera de los últimos 6 pagos). Los mutantes que solo reordenan sumas son equivalentes tras el redondeo a centavos y décimas: ningún unitario los mata, así que el orden se conserva por diseño y no por test (ver el comentario en `proyeccion.spec.ts`).
- Copiar tablas, títulos o el pie del renderizador del reporte de cierre a otro PDF duplica la paginación medida y rompe sus invariantes en silencio → Do instead: importa las piezas exportadas de `reportes/pdf/renderizador.ts` (`medirTabla`, `bloqueTabla`, `titulo`, `planDe`, `componer`…) y `graficas.ts`, como `proyecciones/pdf/`; prueba en `test/*-pdf.e2e-spec.ts` con `test/pdf-paginas.ts`.

## Review
- Capas respetadas (lint verde) y ningún acceso a la base fuera de `src/db`.
- Migraciones: sin DROPs accidentales; tabla nueva con RLS + política + GRANT; test si transforma datos.
- `openapi.json` regenerado y commiteado cuando cambia el contrato.
- Errores vía `ErrorApi` con `codigo` estable; textos en español.
