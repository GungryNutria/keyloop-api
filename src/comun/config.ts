import { plainToInstance } from 'class-transformer';
import { IsIn, IsOptional, Matches, validateSync } from 'class-validator';
import { tokensDeBot, type TokenBot } from '../core/bot';

const POSTGRES = /^postgres(ql)?:\/\/\S+$/;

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

  /** Cómo llega el código de acceso (spec 020): `registro` (al log de la API; nunca en producción) o `whatsapp` (Cloud API de Meta). */
  @IsOptional()
  @IsIn(['registro', 'whatsapp'])
  CODIGO_MODO?: 'registro' | 'whatsapp';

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

  /** Bot de WhatsApp (spec 022): `apagado` por omisión (las rutas `/bot/*` dan 404) o `activo`. */
  @IsOptional()
  @IsIn(['apagado', 'activo'])
  BOT_MODO?: 'apagado' | 'activo';

  /**
   * SHA-256 (hex) de los tokens Bearer del bot (n8n), separados por coma; dos a la vez para rotar. Cada uno puede limitarse a unos
   * alcances con `@alcance+alcance` (`core/bot.ts`); sin `@`, todos. El token en claro solo vive en n8n.
   */
  @IsOptional()
  @Matches(/^[0-9a-f]{64}(@[a-z]+(\+[a-z]+)*)?(,[0-9a-f]{64}(@[a-z]+(\+[a-z]+)*)?)?$/, { message: 'debe ser uno o dos SHA-256 en hex (64 caracteres), separados por coma, con @alcances opcionales' })
  BOT_TOKENS_SHA256?: string;

  /** App Secret de la app de Meta: firma `X-Hub-Signature-256` de los entrantes (secreto: solo en Coolify). */
  @IsOptional()
  @Matches(/^\S{8,}$/, { message: 'debe tener al menos 8 caracteres y sin espacios' })
  WHATSAPP_APP_SECRET?: string;

  /** Sesión web del residente (spec 020, Q3): días sin uso antes de vencer (por omisión 7). */
  @IsOptional()
  @Matches(/^[1-9]\d{0,2}$/, { message: 'debe ser un número de días' })
  RESIDENTE_SESION_INACTIVIDAD_DIAS?: string;

  /** Sesión web del residente: vida máxima en días (por omisión 30). La app no vence. */
  @IsOptional()
  @Matches(/^[1-9]\d{0,2}$/, { message: 'debe ser un número de días' })
  RESIDENTE_SESION_VIDA_MAXIMA_DIAS?: string;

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
  /** Rutas `/residente/*` encendidas (REQ-R27). En producción exigen WhatsApp (spec 020, H6). */
  residentesHabilitado: boolean;
  /** Cómo llega el código de acceso; en producción solo `whatsapp` o nulo (sin proveedor). */
  codigoModo: 'registro' | 'whatsapp' | null;
  /** Datos de la Cloud API de WhatsApp; no nulo si WHATSAPP_TOKEN y WHATSAPP_NUMERO_ID están definidas (spec 021), sin importar `codigoModo`. */
  whatsapp: ConfigWhatsapp | null;
  /** Recordatorios de pago (spec 021): modo y plantillas de los avisos. */
  recordatorios: ConfigRecordatorios;
  /** Vencimiento de la sesión web del residente, en días (spec 020, Q3: 7 sin uso y 30 de vida máxima). */
  residenteSesion: { inactividadDias: number; vidaMaximaDias: number };
  /** Saltos de proxy de confianza (`trust proxy`). */
  confiarProxies: number;
  /** Bot de WhatsApp (spec 022). */
  bot: ConfigBot;
}

export interface ConfigBot {
  modo: 'apagado' | 'activo';
  /** Los tokens válidos: su SHA-256 y sus alcances. */
  tokens: TokenBot[];
  /** Para verificar `X-Hub-Signature-256`; sin él (solo fuera de producción) todo entrante se rechaza con 401. */
  appSecret: string | null;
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
const RECORDATORIOS_REQUERIDAS = ['WHATSAPP_TOKEN', 'WHATSAPP_NUMERO_ID', 'WHATSAPP_PLANTILLA_VENCE', 'WHATSAPP_PLANTILLA_VENCE_CON_ADEUDO', 'WHATSAPP_PLANTILLA_PLAZO'] as const;

/** Valida el entorno y falla al arrancar, con todos los problemas juntos, si algo falta o es inválido. */
export function cargarConfig(env: NodeJS.ProcessEnv): Config {
  const vars = plainToInstance(VariablesEntorno, env);
  const problemas = validateSync(vars).map((e) => `${e.property}: ${Object.values(e.constraints ?? {}).join(', ')}`);
  const habilitado = vars.RESIDENTES_HABILITADO === 'true';
  // AC-R9: el código en el log y las rutas de residente son del PoC; producción no arranca si se configuran así.
  if (vars.APP_ENV === 'production' && vars.CODIGO_MODO === 'registro') {
    problemas.push('CODIGO_MODO: el modo "registro" escribe el código en el log y no se permite en producción');
  }
  const whatsapp = vars.CODIGO_MODO === 'whatsapp';
  const faltan = WHATSAPP_REQUERIDAS.filter((v) => !vars[v]);
  if (whatsapp && faltan.length > 0) problemas.push(`${faltan.join(', ')}: CODIGO_MODO=whatsapp las exige`);
  // H6 (spec 020): en producción las rutas de residente solo se encienden con el código por WhatsApp.
  if (vars.APP_ENV === 'production' && habilitado && !whatsapp) {
    problemas.push('RESIDENTES_HABILITADO: en producción exige CODIGO_MODO=whatsapp y las variables WHATSAPP_*');
  }
  // Spec 021 (AC-12): los recordatorios en el log son solo de desarrollo; por WhatsApp no arrancan sin credenciales ni plantillas.
  const recordatoriosModo = vars.RECORDATORIOS_MODO ?? 'apagado';
  if (vars.APP_ENV === 'production' && recordatoriosModo === 'registro') {
    problemas.push('RECORDATORIOS_MODO: el modo "registro" escribe los avisos en el log y no se permite en producción');
  }
  const faltanRecordatorios = RECORDATORIOS_REQUERIDAS.filter((v) => !vars[v]);
  if (recordatoriosModo === 'whatsapp' && faltanRecordatorios.length > 0) problemas.push(`${faltanRecordatorios.join(', ')}: RECORDATORIOS_MODO=whatsapp las exige`);
  // Spec 022 (T-1): el bot activo exige sus tokens; en producción, también el App Secret para verificar las firmas de Meta.
  const botModo = vars.BOT_MODO ?? 'apagado';
  let tokensBot: TokenBot[] = [];
  try {
    tokensBot = vars.BOT_TOKENS_SHA256 ? tokensDeBot(vars.BOT_TOKENS_SHA256) : [];
  } catch (e) {
    problemas.push(`BOT_TOKENS_SHA256: ${(e as Error).message}`);
  }
  if (botModo === 'activo' && !vars.BOT_TOKENS_SHA256) problemas.push('BOT_TOKENS_SHA256: BOT_MODO=activo la exige');
  if (vars.APP_ENV === 'production' && botModo === 'activo' && !vars.WHATSAPP_APP_SECRET) problemas.push('WHATSAPP_APP_SECRET: en producción BOT_MODO=activo la exige');
  const inactividadDias = Number(vars.RESIDENTE_SESION_INACTIVIDAD_DIAS ?? 7);
  const vidaMaximaDias = Number(vars.RESIDENTE_SESION_VIDA_MAXIMA_DIAS ?? 30);
  if (inactividadDias > vidaMaximaDias) problemas.push('RESIDENTE_SESION_INACTIVIDAD_DIAS: no puede ser mayor que RESIDENTE_SESION_VIDA_MAXIMA_DIAS');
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
    codigoModo: vars.APP_ENV === 'production' ? (whatsapp ? 'whatsapp' : null) : (vars.CODIGO_MODO ?? 'registro'),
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
    confiarProxies: Number(vars.CONFIAR_PROXIES ?? 0),
    bot: { modo: botModo, tokens: tokensBot, appSecret: vars.WHATSAPP_APP_SECRET ?? null },
  };
}
