import { INestApplication, VersioningType } from '@nestjs/common';
import { raw } from 'express';
import { FiltroErrores } from './comun/filtro-errores';
import { crearValidationPipe } from './comun/validacion';

/** El webhook de WhatsApp que n8n reenvía crudo (spec 022). */
export const RUTA_ENTRANTES_BOT = '/api/v1/bot/entrantes';

/** Configuración común de la app (la usan main.ts y las pruebas): /api, /api/v1, errores y validación. */
export function configurarApp(app: INestApplication): void {
  // Spec 022 (T-1): la firma de Meta es sobre el cuerpo CRUDO; solo esta ruta lo conserva como Buffer (el parser JSON de Nest ya no la toca).
  app.use(RUTA_ENTRANTES_BOT, raw({ type: () => true, limit: '1mb' }));
  app.setGlobalPrefix('api');
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
  app.useGlobalFilters(new FiltroErrores());
  app.useGlobalPipes(crearValidationPipe());
}
