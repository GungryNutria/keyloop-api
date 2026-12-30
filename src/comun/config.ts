import { plainToInstance } from 'class-transformer';
import { IsIn, IsOptional, Matches, validateSync } from 'class-validator';
import { AVISO_PRIVACIDAD_VIGENTE, AvisoPrivacidad } from '../core/aviso-privacidad';
import { TERMINOS_VIGENTES, type TerminosCondiciones } from '../core/terminos';
import type { ConfigAlmacenS3 } from './almacen-archivos';
import type { ConfigCorreo } from './correo';
import type { CredencialesOpenpay, ModoPagos } from './openpay';

const POSTGRES = /^postgres(ql)?:\/\/\S+$/;
/** Una sola dirección, sin nombre, comas ni saltos de línea: va en los encabezados del correo. */
const DIRECCION = /^[A-Za-z0-9._+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;

class VariablesEntorno {
  @IsIn(['development', 'test', 'production'])
  APP_ENV!: 'development' | 'test' | 'production';

  @Matches(POSTGRES, { message: 'debe ser una URL postgres://' })
  DATABASE_URL!: string;

  @Matches(POSTGRES, { message: 'debe ser una URL postgres://' })
  DATABASE_URL_MIGRACIONES!: string;

  @Matches(/^https?:\/\/[^/\s]+$/, { message: 'debe ser un origen http(s) sin ruta, p. ej. https://keyloop.example' })
  APP_ORIGEN!: string;

  @IsOptional()
  @Matches(/^\d+$/, { message: 'debe ser un número de puerto' })
  PORT?: string;

  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'debe ser AAAA-MM-DD' })
  KEYLOOP_HOY?: string;

  @IsOptional()
  @Matches(/^[1-9]\d{0,2}$/, { message: 'debe ser un número de horas' })
  SESION_INACTIVIDAD_HORAS?: string;

  @IsOptional()
  @Matches(/^[1-9]\d{0,2}$/, { message: 'debe ser un número de horas' })
  SESION_VIDA_MAXIMA_HORAS?: string;

  /** Interruptor de las rutas de residente (spec 002). Apagado por omisión; producción no lo enciende. */
  @IsOptional()
  @IsIn(['true', 'false'])
  RESIDENTES_HABILITADO?: 'true' | 'false';

  /**
   * Cómo llega el código de acceso (spec 020): `registro` (al log de la API; nunca en producción) o `whatsapp` (Cloud API de Meta).
   * Spec 031: `ninguno` quita el código (el residente crea su contraseña con `POST acceso/crear`; la caja la restablece). Nunca es el
   * modo por omisión: hay que escribirlo. Producción lo admite por decisión del Chief (2026-12-30), que acepta que alguien pueda crear la
   * cuenta de un celular ajeno antes que el residente.
   */
  @IsOptional()
  @IsIn(['registro', 'whatsapp', 'ninguno'])
  CODIGO_MODO?: 'registro' | 'whatsapp' | 'ninguno';

  /** Token de la Cloud API de WhatsApp (secreto: solo en Coolify, nunca en el repo). Con WHATSAPP_NUMERO_ID se carga aunque CODIGO_MODO no sea whatsapp. */
  @IsOptional()
  @Matches(/^\S+$/, { message: 'no debe llevar espacios' })
  WHATSAPP_TOKEN?: string;

  /** Id del número de teléfono de WhatsApp Business que envía (Phone Number ID de Meta). */
  @IsOptional()
  @Matches(/^\d+$/, { message: 'debe ser el id numérico del número de WhatsApp' })
  WHATSAPP_NUMERO_ID?: string;

  /** Nombre de la plantilla de autenticación aprobada por Meta (la del código del residente). */
  @IsOptional()
  @Matches(/^[a-z0-9_]+$/, { message: 'debe ser el nombre de la plantilla (minúsculas, dígitos y _)' })
  WHATSAPP_PLANTILLA?: string;

  /** Idioma de la plantilla (por omisión `es_MX`). */
  @IsOptional()
  @Matches(/^[a-z]{2}(_[A-Z]{2})?$/, { message: 'debe ser un código de idioma como es_MX' })
  WHATSAPP_IDIOMA?: string;

  /** Versión de la Graph API (por omisión `v21.0`). */
  @IsOptional()
  @Matches(/^v\d+\.\d+$/, { message: 'debe ser una versión como v21.0' })
  WHATSAPP_VERSION?: string;

  /** Recordatorios de pago por WhatsApp (spec 021): `apagado` por omisión, `registro` (al log; nunca en producción) o `whatsapp`. */
  @IsOptional()
  @IsIn(['apagado', 'registro', 'whatsapp'])
  RECORDATORIOS_MODO?: 'apagado' | 'registro' | 'whatsapp';

  /** Plantilla de utilidad aprobada por Meta para el aviso "por vencer" (spec 021, aviso 1). */
  @IsOptional()
  @Matches(/^[a-z0-9_]+$/, { message: 'debe ser el nombre de la plantilla (minúsculas, dígitos y _)' })
  WHATSAPP_PLANTILLA_VENCE?: string;

  /** Plantilla de utilidad aprobada por Meta para el aviso "tienes hasta el día N" (spec 021, aviso 2). */
  @IsOptional()
  @Matches(/^[a-z0-9_]+$/, { message: 'debe ser el nombre de la plantilla (minúsculas, dígitos y _)' })
  WHATSAPP_PLANTILLA_PLAZO?: string;

  /**
   * Plantilla de utilidad aprobada por Meta para el aviso 1 que además cobra lo vencido de otros TAGs del titular (spec 022, T-1b):
   * `aviso_vencimiento_con_adeudo`, sin "puedes pagar hasta" (esa fecha solo vale para lo que vence).
   */
  @IsOptional()
  @Matches(/^[a-z0-9_]+$/, { message: 'debe ser el nombre de la plantilla (minúsculas, dígitos y _)' })
  WHATSAPP_PLANTILLA_VENCE_CON_ADEUDO?: string;

  /** Sesión del residente, web y app (spec 020, Q3; spec 055): días sin uso antes de vencer (por omisión 7). */
  @IsOptional()
  @Matches(/^[1-9]\d{0,2}$/, { message: 'debe ser un número de días' })
  RESIDENTE_SESION_INACTIVIDAD_DIAS?: string;

  /** Sesión del residente, web y app: vida máxima en días (por omisión 30). */
  @IsOptional()
  @Matches(/^[1-9]\d{0,2}$/, { message: 'debe ser un número de días' })
  RESIDENTE_SESION_VIDA_MAXIMA_DIAS?: string;

  /**
   * Pago en línea con tarjeta (spec 020 F2): `apagado` por omisión, `sandbox` o `produccion`. El modo fija la URL base de Openpay (no hay
   * variable de host) y los ambientes van separados en los dos sentidos: producción solo `produccion` (o `apagado`) y los demás solo
   * `sandbox` (S2).
   */
  @IsOptional()
  @IsIn(['apagado', 'sandbox', 'produccion'])
  PAGOS_EN_LINEA_MODO?: ModoPagos;

  /** Id del comercio en Openpay (no es secreto, pero solo va en Coolify junto con la llave). */
  @IsOptional()
  @Matches(/^[a-z0-9]{10,40}$/, { message: 'debe ser el id de comercio de Openpay (minúsculas y dígitos)' })
  OPENPAY_MERCHANT_ID?: string;

  /** Llave privada de Openpay (secreto: solo en Coolify, nunca en el repo ni en el log). La llave pública no se usa. */
  @IsOptional()
  @Matches(/^sk_[A-Za-z0-9]{10,64}$/, { message: 'debe ser una llave privada de Openpay (sk_…)' })
  OPENPAY_LLAVE_PRIVADA?: string;

  /** Usuario Basic del webhook de Openpay (spec 020 F2, T-3): el que se captura en el dashboard al registrar el webhook. */
  @IsOptional()
  @Matches(/^[A-Za-z0-9._-]{8,64}$/, { message: 'debe ser un usuario de 8 a 64 caracteres (letras, dígitos, . _ -)' })
  OPENPAY_WEBHOOK_USUARIO?: string;

  /**
   * SHA-256 (hex) de la clave Basic del webhook; dos separados por coma para rotar sin ventana (S8). La clave en claro solo vive en el
   * dashboard de Openpay.
   */
  @IsOptional()
  @Matches(/^[0-9a-f]{64}(,[0-9a-f]{64})?$/, { message: 'debe ser uno o dos SHA-256 en hex minúsculas, separados por coma' })
  OPENPAY_WEBHOOK_CLAVE_SHA256?: string;

  /**
   * Documentos de los titulares (spec 045) en Cloudflare R2 o cualquier S3: las cuatro o ninguna. Sin ellas la función queda apagada. La llave es solo
   * de este bucket y solo va en Coolify.
   */
  @IsOptional()
  @Matches(/^https:\/\/[^/\s]+$/, { message: 'debe ser el origen https de la API S3, sin ruta ni bucket' })
  DOCUMENTOS_S3_ENDPOINT?: string;

  @IsOptional()
  @Matches(/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/, { message: 'debe ser el nombre del bucket' })
  DOCUMENTOS_S3_BUCKET?: string;

  @IsOptional()
  @Matches(/^\S+$/, { message: 'no debe llevar espacios' })
  DOCUMENTOS_S3_LLAVE_ID?: string;

  /** Secreto: solo en Coolify, nunca en el repo ni en el log. */
  @IsOptional()
  @Matches(/^\S+$/, { message: 'no debe llevar espacios' })
  DOCUMENTOS_S3_LLAVE_SECRETA?: string;

  /** `memoria`: guarda los documentos en la memoria de la API (se pierden al reiniciar). Solo desarrollo y pruebas. */
  @IsOptional()
  @IsIn(['memoria'])
  DOCUMENTOS_ALMACEN?: 'memoria';

  /**
   * Spec 050: `true` exige los documentos a todo residente que se da de alta (R-2). Apagado por omisión (compatibilidad): solo se exigen cuando el alta
   * trae `documentosAlta`, para que una web vieja siga dando altas mientras se publica la nueva.
   */
  @IsOptional()
  @IsIn(['true', 'false'])
  DOCUMENTOS_ALTA_EXIGIR?: 'true' | 'false';

  /**
   * Spec 050 (F2): `true` exige el aviso y el reglamento firmados a todo residente, proveedor o escolar que se da de alta (R-7). Apagado por omisión
   * (compatibilidad): no se exigen nunca, tampoco con `documentosAlta`, porque la web de la F1 ya lo manda y todavía no tiene dónde firmar.
   */
  @IsOptional()
  @IsIn(['true', 'false'])
  FIRMAS_ALTA_EXIGIR?: 'true' | 'false';

  /** Spec 051 (E4): envío del enlace del pre-registro por correo. `apagado` por omisión; `smtp` exige todas las `CORREO_*`. */
  @IsOptional()
  @IsIn(['apagado', 'smtp'])
  CORREO_MODO?: 'apagado' | 'smtp';

  @IsOptional()
  @Matches(/^[A-Za-z0-9.-]{1,253}$/, { message: 'debe ser el nombre del servidor, sin protocolo ni puerto' })
  CORREO_SMTP_HOST?: string;

  /** 465 (TLS desde el inicio) o 587 (STARTTLS obligatorio). */
  @IsOptional()
  @IsIn(['465', '587'])
  CORREO_SMTP_PUERTO?: '465' | '587';

  @IsOptional()
  @Matches(/^\S+$/, { message: 'no debe llevar espacios' })
  CORREO_SMTP_USUARIO?: string;

  /** Secreto: solo en Coolify, nunca en el repo ni en el log. */
  @IsOptional()
  @Matches(/^[^\r\n]+$/, { message: 'no debe llevar saltos de línea' })
  CORREO_SMTP_CLAVE?: string;

  @IsOptional()
  @Matches(DIRECCION, { message: 'debe ser una sola dirección de correo, sin nombre' })
  CORREO_REMITENTE?: string;

  @IsOptional()
  @Matches(DIRECCION, { message: 'debe ser una sola dirección de correo, sin nombre' })
  CORREO_RESPONDER_A?: string;

  /**
   * Spec 056 (E5): SHA-256 (hex) de la llave con la que la tarea programada manda la frase del día; dos separados por coma para rotar. Sin ella, la ruta
   * responde 404. La llave en claro no va en la API.
   */
  @IsOptional()
  @Matches(/^[0-9a-f]{64}(,[0-9a-f]{64})?$/, { message: 'debe ser uno o dos SHA-256 en hex minúsculas, separados por coma' })
  FRASE_CLAVE_SHA256?: string;

  /** Saltos de proxy de confianza para leer la IP real del cliente (Traefik y nginx en dev: 2). */
  @IsOptional()
  @Matches(/^\d$/, { message: 'debe ser un número de saltos de 0 a 9' })
  CONFIAR_PROXIES?: string;
}

export interface Config {
  appEnv: 'development' | 'test' | 'production';
  puerto: number;
  databaseUrl: string;
  databaseUrlMigraciones: string;
  appOrigen: string;
  /** Fecha fija (AAAA-MM-DD) solo para pruebas; siempre undefined en producción. */
  keyloopHoy: string | undefined;
  /** Horas sin actividad antes de cerrar la sesión (P2-7: 4). */
  sesionInactividadHoras: number;
  /** Vida máxima de una sesión en horas (P2-7: 14, cubre un turno de 11 a 21 h). */
  sesionVidaMaximaHoras: number;
  /** Rutas `/residente/*` encendidas (REQ-R27). En producción exigen un `CODIGO_MODO` escrito (`whatsapp` o `ninguno`; spec 020, H6, y 031) y `CONFIAR_PROXIES`. */
  residentesHabilitado: boolean;
  /** Cómo llega el código de acceso; en producción solo `whatsapp`, `ninguno` (spec 031, sin código) o nulo (sin definir: el portal no enciende). */
  codigoModo: 'registro' | 'whatsapp' | 'ninguno' | null;
  /** Datos de la Cloud API de WhatsApp; no nulo si WHATSAPP_TOKEN y WHATSAPP_NUMERO_ID están definidas (spec 021), sin importar `codigoModo`. */
  whatsapp: ConfigWhatsapp | null;
  /** Recordatorios de pago (spec 021): modo y plantillas de los avisos. */
  recordatorios: ConfigRecordatorios;
  /** Vencimiento de la sesión del residente, web y app, en días (spec 020, Q3, y 055: 7 sin uso y 30 de vida máxima). */
  residenteSesion: { inactividadDias: number; vidaMaximaDias: number };
  /** Saltos de proxy de confianza (`trust proxy`). */
  confiarProxies: number;
  /** Pago en línea (spec 020 F2): el modo y, si no está apagado, las credenciales de Openpay de ese ambiente. */
  pagosEnLinea: ConfigPagosEnLinea;
  /** Dónde van los documentos de los titulares (spec 045); nulo: la función está apagada. */
  documentos: ConfigAlmacenS3 | 'memoria' | null;
  /** Spec 050: exige los documentos del alta aunque no llegue `documentosAlta` (si no, solo cuando llega). */
  documentosAltaExigir: boolean;
  /** Spec 050 (F2): exige las firmas en el alta. Apagada, lo que se haya firmado se liga igual, pero no se pide. */
  firmasAltaExigir: boolean;
  /** Spec 051 (E4): buzón que manda el enlace del pre-registro; nulo: el envío está apagado. */
  correo: ConfigCorreo | null;
  /** Spec 056 (E5): los SHA-256 de la llave de la frase del día; nulo: `PUT /frase-del-dia` responde 404. */
  fraseClavesSha256: string[] | null;
}

export interface ConfigPagosEnLinea {
  modo: ModoPagos;
  /** No nulo si y solo si el modo no es `apagado`. */
  openpay: CredencialesOpenpay | null;
  /** Basic del webhook (T-3): no nulo si y solo si el modo no es `apagado`. Con el modo apagado el webhook responde 404. */
  webhook: { usuario: string; clavesSha256: string[] } | null;
  /**
   * Spec 020 F2, T-2b: el portal ofrece Pagar (`POST /residente/pagos`, `GET /residente/pagos/a-pagar`, `InicioDto.privada.pagosEnLinea`).
   * Falso con el modo apagado y, en producción, mientras los términos y condiciones vigentes sean borrador
   * (`core/terminos.ts`). Solo corta el Pagar: el arranque, las migraciones, el webhook, el barrido, los reembolsos y el regreso siguen
   * con el modo (nunca se cortan las confirmaciones de pagos abiertos).
   */
  pagar: boolean;
}

export interface ConfigWhatsapp {
  token: string;
  numeroId: string;
  /** Plantilla del código del residente; CODIGO_MODO=whatsapp la exige. */
  plantilla?: string;
  idioma: string;
  version: string;
}

export interface ConfigRecordatorios {
  modo: 'apagado' | 'registro' | 'whatsapp';
  /** Plantillas de los avisos 1 (sola y con adeudo) y 2; RECORDATORIOS_MODO=whatsapp exige las tres. */
  plantillaVence: string | null;
  plantillaVenceConAdeudo: string | null;
  plantillaPlazo: string | null;
}

const WHATSAPP_REQUERIDAS = ['WHATSAPP_TOKEN', 'WHATSAPP_NUMERO_ID', 'WHATSAPP_PLANTILLA'] as const;
const PAGOS_REQUERIDAS = ['OPENPAY_MERCHANT_ID', 'OPENPAY_LLAVE_PRIVADA', 'OPENPAY_WEBHOOK_USUARIO', 'OPENPAY_WEBHOOK_CLAVE_SHA256'] as const;
const DOCUMENTOS_REQUERIDAS = ['DOCUMENTOS_S3_ENDPOINT', 'DOCUMENTOS_S3_BUCKET', 'DOCUMENTOS_S3_LLAVE_ID', 'DOCUMENTOS_S3_LLAVE_SECRETA'] as const;
const CORREO_REQUERIDAS = ['CORREO_SMTP_HOST', 'CORREO_SMTP_PUERTO', 'CORREO_SMTP_USUARIO', 'CORREO_SMTP_CLAVE', 'CORREO_REMITENTE', 'CORREO_RESPONDER_A'] as const;
const RECORDATORIOS_REQUERIDAS = ['WHATSAPP_TOKEN', 'WHATSAPP_NUMERO_ID', 'WHATSAPP_PLANTILLA_VENCE', 'WHATSAPP_PLANTILLA_VENCE_CON_ADEUDO', 'WHATSAPP_PLANTILLA_PLAZO'] as const;

/**
 * Valida el entorno y falla al arrancar, con todos los problemas juntos, si algo falta o es inválido. `aviso` es la versión
 * vigente del aviso de privacidad (spec 023), `terminosPortal` la de los términos y condiciones del portal (spec 025, T-5), que también
 * son los del Pagar (spec 020 F2, T-2b; seguimiento de la 025); solo las pruebas pasan otras.
 */
export function cargarConfig(
  env: NodeJS.ProcessEnv,
  aviso: AvisoPrivacidad = AVISO_PRIVACIDAD_VIGENTE,
  terminosPortal: TerminosCondiciones = TERMINOS_VIGENTES,
): Config {
  // Una `CORREO_*` o `FRASE_CLAVE_SHA256` vacía es una que falta, no un valor mal escrito.
  const vars = plainToInstance(VariablesEntorno, Object.fromEntries(Object.entries(env).filter(([nombre, valor]) => !((nombre.startsWith('CORREO_') || nombre === 'FRASE_CLAVE_SHA256') && valor === ''))));
  const problemas = validateSync(vars).map((e) => `${e.property}: ${Object.values(e.constraints ?? {}).join(', ')}`);
  const habilitado = vars.RESIDENTES_HABILITADO === 'true';
  // AC-R9: el código en el log y las rutas de residente son del PoC; producción no arranca si se configuran así.
  if (vars.APP_ENV === 'production' && vars.CODIGO_MODO === 'registro') {
    problemas.push('CODIGO_MODO: el modo "registro" escribe el código en el log y no se permite en producción');
  }
  const whatsapp = vars.CODIGO_MODO === 'whatsapp';
  const faltan = WHATSAPP_REQUERIDAS.filter((v) => !vars[v]);
  if (whatsapp && faltan.length > 0) problemas.push(`${faltan.join(', ')}: CODIGO_MODO=whatsapp las exige`);
  // H6 (spec 020) y spec 031: en producción las rutas de residente solo se encienden con un modo escrito a propósito, nunca por omisión.
  const deProduccion = whatsapp ? 'whatsapp' : vars.CODIGO_MODO === 'ninguno' ? 'ninguno' : null;
  if (vars.APP_ENV === 'production' && habilitado && deProduccion === null) {
    problemas.push('RESIDENTES_HABILITADO: en producción exige CODIGO_MODO=whatsapp (con las variables WHATSAPP_*) o CODIGO_MODO=ninguno');
  }
  // Spec 023 (AC-11): el portal no se enciende en producción con un aviso de privacidad provisional.
  if (vars.APP_ENV === 'production' && habilitado && aviso.borrador) {
    problemas.push(`RESIDENTES_HABILITADO: en producción exige un aviso de privacidad definitivo (la versión vigente ${aviso.version} es borrador)`);
  }
  // Spec 025 (T-5, review #104 B1): tampoco con unos términos y condiciones provisionales (la evidencia sería de un texto de ejemplo).
  if (vars.APP_ENV === 'production' && habilitado && terminosPortal.borrador) {
    problemas.push(`RESIDENTES_HABILITADO: en producción exige unos términos y condiciones definitivos (la versión vigente ${terminosPortal.version} es borrador)`);
  }
  // Spec 021 (AC-12): los recordatorios en el log son solo de desarrollo; por WhatsApp no arrancan sin credenciales ni plantillas.
  const recordatoriosModo = vars.RECORDATORIOS_MODO ?? 'apagado';
  if (vars.APP_ENV === 'production' && recordatoriosModo === 'registro') {
    problemas.push('RECORDATORIOS_MODO: el modo "registro" escribe los avisos en el log y no se permite en producción');
  }
  const faltanRecordatorios = RECORDATORIOS_REQUERIDAS.filter((v) => !vars[v]);
  if (recordatoriosModo === 'whatsapp' && faltanRecordatorios.length > 0) problemas.push(`${faltanRecordatorios.join(', ')}: RECORDATORIOS_MODO=whatsapp las exige`);
  const inactividadDias = Number(vars.RESIDENTE_SESION_INACTIVIDAD_DIAS ?? 7);
  const vidaMaximaDias = Number(vars.RESIDENTE_SESION_VIDA_MAXIMA_DIAS ?? 30);
  if (inactividadDias > vidaMaximaDias) problemas.push('RESIDENTE_SESION_INACTIVIDAD_DIAS: no puede ser mayor que RESIDENTE_SESION_VIDA_MAXIMA_DIAS');
  // Spec 020 F2 (S2, AC-18): cada ambiente con su cuenta de Openpay, en los dos sentidos; un modo activo exige sus credenciales.
  const pagosModo = vars.PAGOS_EN_LINEA_MODO ?? 'apagado';
  if (vars.APP_ENV === 'production' && pagosModo === 'sandbox') {
    problemas.push('PAGOS_EN_LINEA_MODO: producción no usa el sandbox de Openpay (solo "produccion" o "apagado")');
  }
  if (vars.APP_ENV !== 'production' && pagosModo === 'produccion') {
    problemas.push(`PAGOS_EN_LINEA_MODO: el modo "produccion" solo se permite con APP_ENV=production (aquí ${vars.APP_ENV}: usa "sandbox")`);
  }
  const faltanPagos = PAGOS_REQUERIDAS.filter((v) => !vars[v]);
  if (pagosModo !== 'apagado' && faltanPagos.length > 0) problemas.push(`${faltanPagos.join(', ')}: PAGOS_EN_LINEA_MODO=${pagosModo} las exige`);
  // Spec 045: a medias no arranca, para no dejar apagada en silencio una función que se quiso encender.
  const faltanDocumentos = DOCUMENTOS_REQUERIDAS.filter((v) => !vars[v]);
  const conS3 = faltanDocumentos.length === 0;
  if (!conS3 && faltanDocumentos.length < DOCUMENTOS_REQUERIDAS.length) problemas.push(`${faltanDocumentos.join(', ')}: van las cuatro DOCUMENTOS_S3_* o ninguna`);
  if (vars.DOCUMENTOS_ALMACEN && vars.APP_ENV === 'production') problemas.push('DOCUMENTOS_ALMACEN: "memoria" pierde los documentos al reiniciar y no se permite en producción');
  // Spec 045 (G5): sin esto, todos los celulares contarían como una sola red y la evidencia de cada firma llevaría la IP del proxy. Spec 055: también
  // con el portal, donde todos los residentes compartirían los topes por IP. Con los dos apagados, producción arranca igual que siempre.
  if (vars.APP_ENV === 'production' && (conS3 || habilitado) && Number(vars.CONFIAR_PROXIES ?? 0) < 1) {
    problemas.push('CONFIAR_PROXIES: en producción, con los documentos o el portal de residentes encendidos, es obligatoria (1 o más): sin ella la API ve la IP del proxy y no la del cliente, en la evidencia de las firmas y en los límites por IP (2 con Traefik y nginx delante de la API)');
  }
  // Spec 051 (AC-10, AC-24): encendido a medias no arranca. Solo se dicen los nombres, nunca los valores.
  const correoSmtp = vars.CORREO_MODO === 'smtp';
  const faltanCorreo = CORREO_REQUERIDAS.filter((v) => !vars[v]);
  if (correoSmtp && faltanCorreo.length > 0) problemas.push(`${faltanCorreo.join(', ')}: CORREO_MODO=smtp las exige`);
  if (problemas.length > 0) throw new Error(`Configuración inválida: ${problemas.join('; ')}`);
  return {
    appEnv: vars.APP_ENV,
    puerto: vars.PORT ? Number(vars.PORT) : 3000,
    databaseUrl: vars.DATABASE_URL,
    databaseUrlMigraciones: vars.DATABASE_URL_MIGRACIONES,
    appOrigen: vars.APP_ORIGEN,
    keyloopHoy: vars.APP_ENV === 'production' ? undefined : vars.KEYLOOP_HOY,
    sesionInactividadHoras: Number(vars.SESION_INACTIVIDAD_HORAS ?? 4),
    sesionVidaMaximaHoras: Number(vars.SESION_VIDA_MAXIMA_HORAS ?? 14),
    residentesHabilitado: habilitado,
    codigoModo: vars.APP_ENV === 'production' ? deProduccion : (vars.CODIGO_MODO ?? 'registro'),
    whatsapp:
      vars.WHATSAPP_TOKEN && vars.WHATSAPP_NUMERO_ID
        ? {
            token: vars.WHATSAPP_TOKEN,
            numeroId: vars.WHATSAPP_NUMERO_ID,
            ...(vars.WHATSAPP_PLANTILLA ? { plantilla: vars.WHATSAPP_PLANTILLA } : {}),
            idioma: vars.WHATSAPP_IDIOMA ?? 'es_MX',
            version: vars.WHATSAPP_VERSION ?? 'v21.0',
          }
        : null,
    recordatorios: {
      modo: recordatoriosModo,
      plantillaVence: vars.WHATSAPP_PLANTILLA_VENCE ?? null,
      plantillaVenceConAdeudo: vars.WHATSAPP_PLANTILLA_VENCE_CON_ADEUDO ?? null,
      plantillaPlazo: vars.WHATSAPP_PLANTILLA_PLAZO ?? null,
    },
    residenteSesion: { inactividadDias, vidaMaximaDias },
    documentos: conS3
      ? { endpoint: vars.DOCUMENTOS_S3_ENDPOINT as string, bucket: vars.DOCUMENTOS_S3_BUCKET as string, llaveId: vars.DOCUMENTOS_S3_LLAVE_ID as string, llaveSecreta: vars.DOCUMENTOS_S3_LLAVE_SECRETA as string }
      : vars.DOCUMENTOS_ALMACEN ?? null,
    documentosAltaExigir: vars.DOCUMENTOS_ALTA_EXIGIR === 'true',
    firmasAltaExigir: vars.FIRMAS_ALTA_EXIGIR === 'true',
    confiarProxies: Number(vars.CONFIAR_PROXIES ?? 0),
    fraseClavesSha256: vars.FRASE_CLAVE_SHA256?.split(',') ?? null,
    correo: correoSmtp
      ? {
          host: vars.CORREO_SMTP_HOST as string,
          puerto: Number(vars.CORREO_SMTP_PUERTO),
          tlsDirecto: vars.CORREO_SMTP_PUERTO === '465',
          usuario: vars.CORREO_SMTP_USUARIO as string,
          clave: vars.CORREO_SMTP_CLAVE as string,
          remitente: vars.CORREO_REMITENTE as string,
          responderA: vars.CORREO_RESPONDER_A as string,
        }
      : null,
    pagosEnLinea: {
      modo: pagosModo,
      openpay: pagosModo === 'apagado' ? null : { modo: pagosModo, merchantId: vars.OPENPAY_MERCHANT_ID as string, llavePrivada: vars.OPENPAY_LLAVE_PRIVADA as string },
      webhook: pagosModo === 'apagado' ? null : { usuario: vars.OPENPAY_WEBHOOK_USUARIO as string, clavesSha256: (vars.OPENPAY_WEBHOOK_CLAVE_SHA256 as string).split(',') },
      // T-2b (decisión del review de #93): términos en borrador en producción apagan solo el Pagar; no tumban el arranque.
      pagar: pagosModo !== 'apagado' && !(vars.APP_ENV === 'production' && terminosPortal.borrador),
    },
  };
}
