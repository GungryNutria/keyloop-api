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
| `RESIDENTES_HABILITADO` | opcional, `true` enciende `/api/v1/residente/*` (residentes, spec 002 y 020); apagado por omisión (404). Con `APP_ENV=production` y `true`, la API no arranca sin `CODIGO_MODO=whatsapp` (con las `WHATSAPP_*`) o `CODIGO_MODO=ninguno`, ni sin `CONFIAR_PROXIES` |
| `CODIGO_MODO` | opcional, `registro` (dev: el código de 6 dígitos va al log de la API con el celular enmascarado; con `APP_ENV=production` la API no arranca) o `whatsapp` (Cloud API de Meta con la plantilla de autenticación) o `ninguno` (spec 031: sin código; `POST /residente/acceso/crear` crea la cuenta con contraseña y aviso de privacidad, y la caja la restablece con `POST /titulares/:id/portal/restablecer`; nunca es el modo por omisión: hay que escribirlo, también en producción. Quien sepa el celular de un residente puede crear la cuenta antes que él; la caja la restablece). Los endpoints de código (`acceso/codigo`, `acceso/verificar`, `acceso/contrasena`) responden 404 con `ninguno` y `acceso/crear` responde 404 en los demás modos |
| `WHATSAPP_TOKEN`, `WHATSAPP_NUMERO_ID`, `WHATSAPP_PLANTILLA` | obligatorias con `CODIGO_MODO=whatsapp`: token de la Cloud API (secreto, solo en Coolify), id del número que envía y nombre de la plantilla aprobada. Token y número se cargan si están definidos, sin depender de `CODIGO_MODO` (spec 021) |
| `RECORDATORIOS_MODO` | opcional, recordatorios de pago (spec 021): `apagado` (por omisión), `registro` (dev: el aviso va al log con el celular enmascarado; con `APP_ENV=production` la API no arranca) o `whatsapp` (exige `WHATSAPP_TOKEN`, `WHATSAPP_NUMERO_ID` y las tres plantillas de aviso) |
| `WHATSAPP_PLANTILLA_VENCE`, `WHATSAPP_PLANTILLA_VENCE_CON_ADEUDO`, `WHATSAPP_PLANTILLA_PLAZO` | obligatorias con `RECORDATORIOS_MODO=whatsapp`: plantillas de utilidad aprobadas para el aviso de por vencer, el de por vencer con lo pendiente de otros TAGs y el de plazo |
| `WHATSAPP_IDIOMA`, `WHATSAPP_VERSION` | opcionales: idioma de la plantilla (`es_MX`) y versión de la Graph API (`v21.0`) |
| `RESIDENTE_SESION_INACTIVIDAD_DIAS`, `RESIDENTE_SESION_VIDA_MAXIMA_DIAS` | opcionales: la sesión del residente, en la web (cookie `__Host-keyloop-residente`) y en la app (Bearer), vence tras estos días sin uso (7) o de vida (30) |
| `CONFIAR_PROXIES` | saltos de proxy de confianza para leer la IP real del cliente (límites del portal, de la firma en el celular y del pre-registro, y evidencia de cada firma); 0 por omisión. Es 2 con cliente → Traefik → nginx → API, en desarrollo y en producción. Obligatoria (1 o más) con `APP_ENV=production` y los documentos (`DOCUMENTOS_S3_*`) o el portal (`RESIDENTES_HABILITADO`) encendidos: sin ella la API no arranca |
| `DOCUMENTOS_ALTA_EXIGIR` | opcional, spec 050: `true` exige los documentos (INE, comprobante y, si es inquilino, contrato) a todo residente que se da de alta con los documentos encendidos. Apagado por omisión: solo se exigen cuando el alta trae `documentosAlta` (la web nueva), para que la web vieja siga dando altas durante la publicación. Encenderlo cuando la web nueva ya esté publicada |
| `FIRMAS_ALTA_EXIGIR` | opcional, spec 050 (F2): `true` exige el aviso de privacidad y el reglamento firmados a todo residente, proveedor o escolar que se da de alta con los documentos encendidos. Apagado por omisión: no se exigen nunca, tampoco cuando el alta trae `documentosAlta` (la web de la F1 lo manda y no tiene dónde firmar); lo que sí se firmó se liga igual. Encenderlo cuando la web con el paso de firmas ya esté publicada, y apagarlo antes de regresar a una web anterior. No aplica a los pre-registros (spec 051): ahí las firmas se exigen siempre |
| `CORREO_MODO` | opcional, spec 051: `apagado` (por omisión) o `smtp`. Con `smtp`, la caja puede mandar por correo el enlace del pre-registro y son obligatorias las seis que siguen: si falta una, la API no arranca y dice cuál. Ver «Correo del pre-registro» |
| `CORREO_SMTP_HOST` / `CORREO_SMTP_PUERTO` | servidor de salida y puerto: `465` (TLS desde el inicio) o `587` (STARTTLS obligatorio) |
| `CORREO_SMTP_USUARIO` / `CORREO_SMTP_CLAVE` | cuenta del buzón. La clave es secreta: solo en Coolify |
| `CORREO_REMITENTE` / `CORREO_RESPONDER_A` | una sola dirección cada una, sin nombre (el nombre visible es siempre «InnovAccess») |
| `FRASE_CLAVE_SHA256` | opcional, spec 056: SHA-256 (hex) de la llave con la que una tarea programada manda la frase del día; dos separados por coma para rotar. Sin ella, `PUT /api/v1/frase-del-dia` responde 404 y la web enseña las frases de reserva. Ver «Frase del día» |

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
| `npm run sembrar:f1` | siembra el escenario ficticio F1-I (spec 003: una empresa "InnovAccess" con Demo Norte y Demo Sur, sin operador) con `DATABASE_URL` (rol de la app), con ts-node (desarrollo); se niega con `APP_ENV=production` |
| `npm run sembrar:f1:dist` | lo mismo con el archivo compilado `dist/sembrar-f1.js`, sin ts-node (así corre dentro de la imagen) |
| `npm run sembrar:f1r` / `sembrar:f1r:dist` | agrega a una base que ya tiene F1-I la extensión ficticia F1-R de la app de residentes (spec 002): correos de María (`maria.ejemplo@example.com`, cuenta con contraseña `demo-f1r-no-real`) y de Ana (`ana.prueba@example.com`, sin cuenta: se activa con código), los TAGs `10000005` y `10000006`, y el vehículo "Sedán Demo" sin placas. Se puede repetir sin duplicar; se niega con `APP_ENV=production` |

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
- **Alta de privadas (spec 003, REQ-3).** `POST /api/v1/privadas` (solo administrador; `CrearPrivadaDto`, responde `201 { id }`) crea la privada de la empresa de la sesión, su serie de folios y, si se pide, copia la configuración de otra privada con `copiar_configuracion`. No hay operador ni alta de empresas: `/plataforma/*` ya no existe (404).
- **Funciones SQL.** `estado_cobranza(...)` equivale a `src/core/estado-cobranza.ts` (la prueba `estado-cobranza.e2e-spec.ts` compara más de 20,000 combinaciones). `copiar_configuracion(origen, destino)` copia la configuración dentro de una empresa.
- **Pendiente para T-5.** `usuarios`, `sesiones` e `intentos_acceso` se consultan antes de tener contexto (entrar): con RLS forzado necesitan funciones `SECURITY DEFINER` o equivalentes. `intentos_acceso` no tiene política: la app no ve nada hasta entonces.

## Despliegue (runbook, T-14)

Marcas: **[hecho T-14 (1)]** verificado en local con Docker; **[T-14 (2)]** crear en Coolify; **[T-14 (3)]** verificar en Coolify. Hasta que se hagan, lo marcado no está verificado.

### Imágenes [hecho T-14 (1)]

- `Dockerfile` (esta API): `node:24-alpine`, build con `npm run build`, solo dependencias de producción, usuario `node` (no root) y `HEALTHCHECK` a `GET /api/health`. Arranca con `node dist/migrar.js && node dist/main.js`: `src/migrar.ts` corre las migraciones pendientes con `DATABASE_URL_MIGRACIONES` (rol dueño) y termina; si falla, el contenedor no arranca.
- PDFKit y fontkit funcionan en la imagen con Node 24 sin banderas (el PDF del ticket se generó dentro del contenedor).
- `keyloop-web` tiene su `Dockerfile` (build de Vite + `nginx:1.29-alpine`) y recibe `API_INTERNA`.
- Medido en local: API 103 MB comprimida (520 MB en disco), web 26 MB (94 MB en disco). En reposo: API 143 MiB, web 12 MiB de 64.

### Variables

| Recurso | Variable | Valor |
|---|---|---|
| `keyloop-api` | `APP_ENV` | `production` |
| `keyloop-api` | `DATABASE_URL` | `postgres://keyloop_app:<clave-app>@keyloop-db:5432/keyloop` (secreto) |
| `keyloop-api` | `DATABASE_URL_MIGRACIONES` | `postgres://keyloop_owner:<clave-dueño>@keyloop-db:5432/keyloop` (secreto) |
| `keyloop-api` | `APP_ORIGEN` | `https://keyloop.mejsoftware.com` |
| `keyloop-web` | `API_INTERNA` | `http://keyloop-api:3000` |

El host de la base (`keyloop-db`) es el nombre del recurso en la red de Coolify; ajústalo al que muestre Coolify. Las claves las genera quien despliega y van solo en las variables de Coolify, nunca en el repo ni en el chat. Con `APP_ENV=production` la API no publica OpenAPI y `sembrar:f1` se niega a correr.

**Datos de demostración (staging o desarrollo, nunca producción).** La imagen trae la siembra F1 compilada: dentro del contenedor, con `APP_ENV` distinto de `production` (p. ej. `staging`), `node dist/sembrar-f1.js` crea la empresa InnovAccess, sus dos privadas, usuarios y TAGs ficticios de F1-I (contraseña `demo-f1-no-real`). Con `APP_ENV=production` termina con error y no escribe nada.

### Recursos de Coolify [T-14 (2)]

| Recurso | Configuración |
|---|---|
| `keyloop-db` | Postgres 17, sin puerto público, 512 MB, respaldo diario (T-16) |
| `keyloop-api` | imagen `ghcr.io/gungrynutria/keyloop-api` (o build desde el repo), **sin dominio**, puerto 3000, 2 GB en producción, healthcheck `/api/health` |
| `keyloop-web` | imagen `ghcr.io/gungrynutria/keyloop-web`, dominio `https://keyloop.mejsoftware.com`, 64 MB |

DNS: `keyloop.mejsoftware.com` apunta al servidor de Coolify (registro comodín). La IP y los demás recursos del servidor no se documentan en este repo público.

### Orden de despliegue

1. **Base (una sola vez) [T-14 (2)].** Con el superusuario de `keyloop-db`: `CREATE ROLE keyloop_owner LOGIN PASSWORD '...' CREATEROLE; CREATE ROLE keyloop_app LOGIN PASSWORD '...'; CREATE DATABASE keyloop OWNER keyloop_owner;` (es lo mismo que hace `test/global-setup.ts`). La migración `seguridad` usa el `keyloop_app` ya creado y le da sus permisos.
2. Subir `keyloop-api` con sus variables. Al arrancar migra y levanta; el recurso queda sano cuando el healthcheck da 200.
   - **Healthcheck sin curl.** La imagen (`node:24-alpine`) no trae `curl`; el `HEALTHCHECK` del `Dockerfile` usa `wget` de BusyBox: `wget -q -O /dev/null http://127.0.0.1:3000/api/health`. El healthcheck que se configure en Coolify (recurso `keyloop-api`) debe usar **el mismo comando** (o `node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"`), nunca `curl`.
3. Subir `keyloop-web` con `API_INTERNA`. Arranca aunque la API no exista (responde 502 en `/api/` hasta que aparezca).
4. Primer usuario: **ya no hay operador** (spec 003, ADR 0004). En una base nueva y vacía ya migrada, el arranque crea la empresa InnovAccess, su primera privada (con su serie de folios) y su primer administrador (ver "Arranque de una instalación nueva" abajo). En producción, la migración `1795734000000-empresa-unica` convierte la cuenta `operador` en administrador (ver "Empresa única").
5. Verificar: `curl https://keyloop.mejsoftware.com/api/health` da 200; el puerto 3000 de la API no responde desde fuera; el certificado es válido [T-14 (3)].
6. **Red interna [T-14 (3)].** TODO: Verify en Coolify 4.7.6 que la web llega a `http://keyloop-api:3000`. Si no, plan B: `api.keyloop.mejsoftware.com` con CORS cerrado al origen web y cookie con `Domain=keyloop.mejsoftware.com` (cambia la cookie `__Host-`; requiere cambio de código).

Cada despliegue con migración: respaldo manual de `keyloop-db` antes (paso del runbook de respaldos, T-16).

### Recordatorios por WhatsApp: tarea programada (spec 021, T-3)

En Coolify, recurso de la API → **Scheduled Tasks** → nueva tarea en el contenedor de la API:

| Campo | Valor |
|---|---|
| Comando | `node dist/recordatorios.js` |
| Frecuencia (cron) | `0 * * * *` (cada hora, en punto) |

- Usa el entorno de la API: `DATABASE_URL`, `RECORDATORIOS_MODO` y las `WHATSAPP_*`. Con `RECORDATORIOS_MODO=apagado` no hace nada.
- Cada hora revisa las privadas con recordatorios encendidos y solo envía en las que ya llegó su hora local (`recordatorios_hora`, 9:00 por omisión), hasta las 20:00.
- Hay una corrida por privada y día. Si ya terminó, la siguiente hora no hace nada ("ya corrió hoy"). Si quedó abierta (un `fallido` por reintentar, hasta 3 intentos, o una pausa por un 429 de Meta), la siguiente hora la retoma.
- Nunca manda dos veces el mismo aviso (llave titular + periodo + tipo). Un timeout o un error de red queda "sin confirmar" y no se reintenta.
- Un candado de Postgres evita dos corridas a la vez. Correrla a mano (`node dist/recordatorios.js` en la terminal del contenedor) es seguro.
- Entre una llamada a Meta y la siguiente pasa 1 s. El resumen del día está en `GET /api/v1/recordatorios/resumen` (supervisor y administrador).

### Pago en línea: barrido y webhook de Openpay (spec 020 F2, T-3)

Solo con `PAGOS_EN_LINEA_MODO` en `sandbox` (dev) o `produccion`. En Coolify, recurso de la API → **Scheduled Tasks**:

| Campo | Valor |
|---|---|
| Comando | `node dist/pagos-barrido.js` |
| Frecuencia (cron) | `0,15,30,45 * * * *` (cada 15 min) |

- Concilia sin depender del webhook: busca por `order_id` los pagos `creando` de más de 2 min (el POST nunca respondió), consulta los `pendiente` y `expirado` de las últimas 48 h y reintenta los `por_reembolsar` con espera creciente (2, 4, 8… min, hasta 4 h). Antes de reintentar un reembolso siempre consulta el cargo: si ya está reembolsado, no repite el POST.
- Un candado de Postgres evita dos corridas a la vez; correrla a mano es seguro. Con el modo `apagado` no hace nada.
- Webhook: `https://<dominio>/api/v1/pasarela/openpay/notificaciones`, con Basic: el usuario de `OPENPAY_WEBHOOK_USUARIO` y la clave cuyo SHA-256 está en `OPENPAY_WEBHOOK_CLAVE_SHA256` (la clave en claro solo se captura en el dashboard de Openpay). Al registrarlo, Openpay manda un código de verificación que la API escribe en el log (`Webhook de Openpay: código de verificación …`). Para rotar la clave: agrega el hash nuevo separado por coma, redeploy, cambia la clave en el dashboard y quita el hash viejo.
- Las líneas `ALERTA pago …` del log (monto distinto, reembolso fallido 3 veces) se revisan a mano hasta que salga la lista «Pagos en línea» (T-4).

### Documentos de titulares: borrado programado (spec 045, G6)

Solo con las cuatro `DOCUMENTOS_S3_*`. En Coolify, recurso de la API → **Scheduled Tasks**:

| Campo | Valor |
|---|---|
| Comando | `node dist/documentos-borrado.js` |
| Frecuencia (cron) | `30 9 * * *` (diario; 3:30 a. m. en el centro de México si el servidor usa UTC) |

- A los 30 días borra del almacén lo eliminado, lo reemplazado y las subidas que fallaron o se interrumpieron. Nunca borra un documento vigente ni uno firmado, aunque se haya reemplazado.
- Sale con 1 si algo falló o si queda algo con más de 30 días: activa en Coolify el aviso de tareas programadas fallidas. Esas líneas llevan `ALERTA` en el log.
- El administrador lo ve en `GET /api/v1/documentos/borrado`, que también avisa si la tarea lleva más de 48 horas sin correr.
- Antes de borrar comprueba que el almacén tenga los documentos vigentes. Si no los encuentra, no toca nada y avisa.
- Un candado de Postgres evita dos corridas a la vez. Correrla a mano o de más es seguro.

### Correo del pre-registro (spec 051, E4)

Apagado hasta que exista el buzón y el Chief autorice encenderlo. La caja escribe el correo en la pantalla del QR y la API manda ese mismo enlace (`POST /api/v1/pre-registros/:id/correo`); el QR sigue sirviendo. Si el envío falla responde 502 y se usa el QR. No hay reintento automático ni cola.

- Topes: 3 envíos por pre-registro, 30 intentos por usuario de caja en una hora y 5 a una misma dirección en 24 horas. Si el mensaje no llegó a transmitirse (falla o silencio al conectar, cifrar, autenticarse o antes de que el servidor acepte el contenido), el intento no le cuenta a la dirección; solo cuentan un rechazo definitivo (5xx) del destinatario (`RCPT TO`) y el mensaje ya transmitido. Un rechazo temporal (4xx) del destinatario, o del remitente o de `DATA`, no cuenta.
- Un 502 no asegura que el correo no llegó: el servidor pudo aceptarlo sin que llegara la respuesta. Volver a mandar puede duplicarlo.
- Una variable `CORREO_*` vacía cuenta como faltante y no impide arrancar apagado; un valor mal escrito sí, aunque el modo sea `apagado`.
- TLS 1.2 o más con certificado válido; 15 segundos como máximo por envío.
- La dirección y el enlace no se guardan ni salen en el log; el log lleva solo el código del fallo (p. ej. `EAUTH (535)`).
- Antes de encender:
  - el dominio del remitente con SPF, DKIM y DMARC del proveedor, o los correos caerán en no deseados;
  - el rastreo de clics del proveedor apagado: reescribe el enlace, que lleva el token;
  - que el buzón no guarde copia en Enviados, o limitar quién entra al buzón: cada copia tiene un enlace vivo;
  - revisar otra vez la versión y los avisos de seguridad de `nodemailer`;
  - tener publicada la página `/registro` de la web;
  - OK del Chief. Después, mandar uno de prueba a un correo propio desde la caja.
- Para apagar: `CORREO_MODO=apagado` y reiniciar la API.

### Frase del día (spec 056, E5)

Una tarea programada de fuera manda cada mañana una frase, la misma para todas las privadas. **Nadie la revisa antes de salir.** Sin frase del día, la web enseña una de reserva.

```bash
curl -X PUT https://<dominio>/api/v1/frase-del-dia -H "Authorization: Bearer $FRASE_LLAVE" -H 'Content-Type: application/json' -d '{"texto":"Una cosa a la vez también es avanzar."}'
```

- Responde `200 { fecha, creada }`. Gana la primera del día (America/Mexico_City): repetirla da `creada: false` y no cambia nada, así que reintentar es seguro.
- El texto lleva de 10 a 120 caracteres en una línea: letras del español, números, espacios y `. , ; : ¡ ! ¿ ? ( ) « » … % -`, sin enlaces. Lo demás da 422 `FRASE_INVALIDA`; la API no lo corrige.
- Otros errores: 404 (sin `FRASE_CLAVE_SHA256`), 401 (llave mala) y 429 (20 llaves malas en 10 minutos desde la misma red; una buena siempre pasa).

**Llave.** Son 32 bytes al azar. La genera quien despliega (`openssl rand -hex 32`) y la guarda solo como secreto de la tarea, nunca en el repo ni en el chat. En Coolify va su SHA-256, en `FRASE_CLAVE_SHA256`: `printf %s "$FRASE_LLAVE" | shasum -a 256 | cut -d' ' -f1`. Pega solo ese valor: si está mal escrito, la API no arranca. Para rotarla: agrega el hash nuevo separado por coma, redeploy, cambia la llave en la tarea y quita el hash viejo. Si se filtró, quita su hash y haz redeploy de una vez.

**Retirar la frase de hoy.** En la terminal del contenedor de Postgres, con el superusuario de la base:

```sql
UPDATE frases_dia SET retirada_en = now() WHERE fecha = (now() AT TIME ZONE 'America/Mexico_City')::date;
```

Debe decir `UPDATE 1`. Desde ese momento la API ya no la entrega y la tarea no puede poner otra ese día. Para deshacerlo, lo mismo con `retirada_en = NULL`. Para que entre otra ese mismo día, `DELETE FROM frases_dia` con el mismo `WHERE`.

### Altas en espera: purga (spec 050 y 051)

Lo que se sube en un alta de la caja que nunca se termina se borra al vencer (24 horas). Lo de un pre-registro que la persona llenó en su celular, a las 48 horas de crearlo; si la caja lo cancela, sus datos se borran en el momento y sus archivos y firmas en la siguiente corrida. En Coolify, recurso de la API → **Scheduled Tasks**:

| Campo | Valor |
|---|---|
| Comando | `node dist/altas-purga.js` |
| Frecuencia (cron) | `15 * * * *` (cada hora) |

- Deja en `fallido` y borra del almacén los documentos que nadie ligó, y quita el nombre, la unidad y lo demás que se capturó en el alta. Nunca toca lo ya ligado a un titular.
- **Antes de regresar la API a una versión sin pre-registros (spec 051):** cancela los pre-registros vivos y corre esta purga con la versión nueva. La anterior no sabe de ellos: los trataría como altas de la caja, sin exigir firmas ni quién lo tiene, y su purga no borra lo que capturó la persona.
- Sale con 1 si un archivo no se pudo borrar; se reintenta en la siguiente corrida. Sin `DOCUMENTOS_S3_*` igual quita los datos personales de las altas vencidas.
- Un candado de Postgres evita dos corridas a la vez. Correrla a mano o de más es seguro.

### Arranque de una instalación nueva (spec 003, T-40)

Solo para una base **vacía y ya migrada** (0 empresas). Dentro del contenedor de la API (terminal de Coolify), con `DATABASE_URL_MIGRACIONES` ya puesta (es el rol que migra):

```
read -rs ARRANQUE_CONTRASENA && export ARRANQUE_CONTRASENA   # escribe la contraseña sin eco: no queda en el historial
node dist/arranque.js --privada "Nombre de la privada" --zona America/Monterrey --folio 1 --usuario admin
```

- Datos: `--privada`, `--zona` (IANA), `--folio` (inicial de la serie de tickets) y `--usuario`, o sus variables `ARRANQUE_PRIVADA`, `ARRANQUE_ZONA`, `ARRANQUE_FOLIO` y `ARRANQUE_USUARIO`.
- La contraseña (12 caracteres o más) nunca va en argumentos: `ARRANQUE_CONTRASENA` o la primera línea de stdin. **Modo interactivo:** si no pones `ARRANQUE_CONTRASENA` y la terminal es interactiva, el script la pide sin eco (no la escribas inline en el comando: quedaría en el historial). Se escribe en esa terminal, nunca en el repo ni en el chat.
- Si ya existe una empresa, se niega y no cambia nada; no imprime la contraseña. Tras correrlo, el administrador entra con su usuario y puede dar de alta usuarios y más privadas desde la app.
- En desarrollo también sirve `npm run arranque -- ...` (usa el compilado de `dist/`).

### Empresa única (spec 003, fase D; ADR 0004)

La migración `1795734000000-empresa-unica` retira el rol `operador` y deja una sola empresa. Pasos, en una transacción:

1. Si hay **más de una empresa**, se detiene con `Hay N empresas; la 003 solo admite una (InnovAccess). No se cambió nada.` y no cambia nada (AC-5). Con 0 empresas (base nueva) solo cambia el esquema. Si hay usuarios `operador` y 0 empresas, se detiene con `Hay operadores sin empresa; no se cambió nada.`
2. La empresa se llama `InnovAccess`.
3. Los usuarios `operador` pasan a `administrador` de esa empresa; se borran las sesiones sin empresa (la del operador: tiene que volver a entrar).
4. `usuarios.rol` sin `operador` (se quita `usuarios_rol_empresa_ck`) y `usuarios.empresa_id` y `sesiones.empresa_id` pasan a `NOT NULL`.
5. Se borran las políticas `operador_*` y `operador_lee_plataforma`, las funciones `app_es_operador()` y `acceso_crear_operador(...)` y el `INSERT` de `keyloop_acceso` sobre `usuarios`. **Se conservan** el `INSERT` de `keyloop_acceso` sobre `bitacora`, `USAGE` en `bitacora_id_seq` y la política `acceso_operador` (a pesar del nombre): `acceso_cambiar_contrasena` (`1795733500000`) deja bitácora con ese rol; sin ellos, cambiar la contraseña falla con 500 (lo detectó `test/contrasena.e2e-spec.ts`). Ninguna otra función `acceso_*` ni `residente_*` inserta en `usuarios`.
6. Una fila de bitácora `entidad 'empresa'`, `accion 'migracion_empresa_unica'` con `{ administradoresConvertidos, sesionesCerradas }`. La bitácora es de solo inserción: las filas viejas no se tocan. La fila `crear_operador` (sin empresa) deja de verse por la API; sigue en la tabla y en los respaldos.
7. `down`: recrea lo borrado para poder regresar en dev (no devuelve el rol de la cuenta convertida ni el nombre anterior de la empresa).

**Reinicio de dev (E-6; lo autoriza Edgardo antes del merge a `develop`).** Los datos de dev son todos ficticios (F1), así que se rehacen con F1-I en lugar de migrarlos:

1. Avisar y confirmar que nadie usa dev. No tocar producción.
2. En Coolify, el Postgres **de dev** (TODO: Verify el nombre del recurso; no es el de producción): detener antes la API de dev (si no, mantiene conexiones abiertas y el `DROP` falla) y dejar la base vacía (`DROP DATABASE keyloop WITH (FORCE); CREATE DATABASE keyloop OWNER keyloop_owner;`) y conservar los roles `keyloop_owner` y `keyloop_app` con sus contraseñas.
3. Desplegar la API de dev con la imagen nueva: al arrancar corre las migraciones sobre la base vacía (0 empresas: solo esquema).
4. Terminal del contenedor de la API de dev, con `APP_ENV` distinto de `production`: `node dist/sembrar-f1.js` (F1-I) y después `node dist/sembrar-f1r.js` (F1-R). Se niegan con `APP_ENV=production`.
5. Verificar: entrar con `admin.demo` / `demo-f1-no-real` (ve Demo Norte y Demo Sur), `caja.sur` solo ve Demo Sur, y `GET /api/v1/plataforma/empresas` responde 404, igual que cualquier ruta inexistente.

**Migración en producción (RNF-5; fuera del horario de caja, Edgardo la autoriza).**

1. Respaldo de `keyloop-db` de producción y comprobar que se puede restaurar (runbook de respaldos).
2. Conteos **antes** (con el rol dueño, que ve todo con RLS sin FORCE o con un superusuario): `SELECT count(*) FROM empresas, privadas, usuarios, titulares, unidades, vehiculos, tags, tickets` por separado, `SELECT siguiente FROM series_folio`, `SELECT rol, count(*) FROM usuarios GROUP BY 1`. Esperado hoy: 1 empresa, 1 privada, 2 usuarios (1 administrador y 1 operador) [H, conteo del 2026-12-06].
3. Desplegar: la API migra al arrancar. Si hay más de una empresa, la migración se detiene y el contenedor no arranca (revisar logs; no cambió nada).
4. Conteos **después**: iguales, salvo `sesiones` (sin la del operador) y `bitacora` (+1 fila). `operador` es ahora `administrador` y la empresa se llama `InnovAccess`. El operador vuelve a entrar con su contraseña de siempre.
5. Si algo sale mal: restaurar el respaldo y desplegar la imagen anterior (ver Rollback); no correr `down` a mano sobre datos reales.

### Rollback

- **Solo código:** en Coolify, volver a desplegar la imagen anterior (`:<sha>` previo de GHCR). Si la versión nueva no migró nada, es todo.
- **Con migración:** las migraciones de TypeORM tienen `down`, pero con datos de caja la vía segura es restaurar el respaldo tomado antes del despliegue (T-16) y desplegar la imagen anterior. No ejecutes `down` a mano sobre datos reales sin respaldo.
- **De la 041 a la 045:** la imagen anterior trabaja sobre la base ya migrada; antes de volver a publicar hay que reparar: `scripts/regreso-041-045.md`.
- **A una versión anterior a la 1797281500000 (datos fiscales con versiones):** la imagen anterior trabaja sobre la base ya migrada, pero no puede corregir los datos de facturación de un titular (error 500) y muestra las facturas pendientes con los datos del cobro, no con los corregidos: antes de hacer una, compara con la ficha del titular.
- **La migración falla al arrancar:** el contenedor sale con error y Coolify conserva la versión anterior; revisa los logs, corrige y vuelve a desplegar.

### Verificación local (T-14 (1))

`docker compose` temporal (Postgres 17 + API + web, fuera del repo): migraciones aplicadas (6), `GET /api/health` 200 por el nginx, login de `caja.norte` de F1, ticket creado y su PDF (`application/pdf`, `%PDF-1.3`) y la API corre como `uid=1000(node)`.
