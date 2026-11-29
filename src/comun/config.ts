import { plainToInstance } from 'class-transformer';
import { IsIn, IsOptional, Matches, validateSync } from 'class-validator';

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

  /** Cómo llega el código por correo. Único valor del PoC: `registro` (va al log de la API; nunca en producción). */
  @IsOptional()
  @IsIn(['registro'])
  CODIGO_MODO?: 'registro';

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
  /** Rutas `/residente/*` encendidas (REQ-R27). Siempre falso en producción. */
  residentesHabilitado: boolean;
  /** Modo del código por correo; nulo en producción (todavía no hay proveedor real). */
  codigoModo: 'registro' | null;
  /** Saltos de proxy de confianza (`trust proxy`). */
  confiarProxies: number;
}

/** Valida el entorno y falla al arrancar, con todos los problemas juntos, si algo falta o es inválido. */
export function cargarConfig(env: NodeJS.ProcessEnv): Config {
  const vars = plainToInstance(VariablesEntorno, env);
  const problemas = validateSync(vars).map((e) => `${e.property}: ${Object.values(e.constraints ?? {}).join(', ')}`);
  const habilitado = vars.RESIDENTES_HABILITADO === 'true';
  // AC-R9: el código en el log y las rutas de residente son del PoC; producción no arranca si se configuran así.
  if (vars.APP_ENV === 'production' && vars.CODIGO_MODO === 'registro') {
    problemas.push('CODIGO_MODO: el modo "registro" escribe el código en el log y no se permite en producción');
  }
  if (vars.APP_ENV === 'production' && habilitado) {
    problemas.push('RESIDENTES_HABILITADO: no se puede encender en producción mientras no exista un proveedor de correo real');
  }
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
    codigoModo: vars.APP_ENV === 'production' ? null : (vars.CODIGO_MODO ?? 'registro'),
    confiarProxies: Number(vars.CONFIAR_PROXIES ?? 0),
  };
}
