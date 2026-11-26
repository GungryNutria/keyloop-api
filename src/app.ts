import { INestApplication, VersioningType } from '@nestjs/common';
import { FiltroErrores } from './comun/filtro-errores';
import { crearValidationPipe } from './comun/validacion';

/** Configuración común de la app (la usan main.ts y las pruebas): /api, /api/v1, errores y validación. */
export function configurarApp(app: INestApplication): void {
  app.setGlobalPrefix('api');
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
  app.useGlobalFilters(new FiltroErrores());
  app.useGlobalPipes(crearValidationPipe());
}
