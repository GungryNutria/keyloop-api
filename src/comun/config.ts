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
}

export interface Config {
  appEnv: 'development' | 'test' | 'production';
  puerto: number;
  databaseUrl: string;
  databaseUrlMigraciones: string;
  appOrigen: string;
  /** Fecha fija (AAAA-MM-DD) solo para pruebas; siempre undefined en producción. */
  keyloopHoy: string | undefined;
}

/** Valida el entorno y falla al arrancar, con todos los problemas juntos, si algo falta o es inválido. */
export function cargarConfig(env: NodeJS.ProcessEnv): Config {
  const vars = plainToInstance(VariablesEntorno, env);
  const errores = validateSync(vars);
  if (errores.length > 0) {
    const detalle = errores
      .map((e) => `${e.property}: ${Object.values(e.constraints ?? {}).join(', ')}`)
      .join('; ');
    throw new Error(`Configuración inválida: ${detalle}`);
  }
  return {
    appEnv: vars.APP_ENV,
    puerto: vars.PORT ? Number(vars.PORT) : 3000,
    databaseUrl: vars.DATABASE_URL,
    databaseUrlMigraciones: vars.DATABASE_URL_MIGRACIONES,
    appOrigen: vars.APP_ORIGEN,
    keyloopHoy: vars.APP_ENV === 'production' ? undefined : vars.KEYLOOP_HOY,
  };
}
