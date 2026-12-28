import { INestApplication, VersioningType } from '@nestjs/common';
import { json, type NextFunction, type Request, type Response } from 'express';
import { FiltroErrores } from './comun/filtro-errores';
import { crearValidationPipe } from './comun/validacion';

/** Configuración común de la app (la usan main.ts y las pruebas): /api, /api/v1, errores y validación. */
export function configurarApp(app: INestApplication): void {
  app.setGlobalPrefix('api');
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
  // Spec 045 (G5): la página pública de firma. Nada se guarda en caché ni sale en `Referer`, y su cuerpo tiene un tope propio, que se revisa antes que el
  // general: poco para abrir y leer; en firmar, un trazo de 5,000 puntos con un decimal.
  const firma = '/api/v1/firma';
  app.use(firma, (_: Request, res: Response, sigue: NextFunction) => {
    res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' });
    sigue();
  });
  // Envuelto: si Nest ve un `jsonParser` ya puesto, no registra el suyo y las demás rutas se quedan sin cuerpo.
  const cuerpo = (limit: string) => {
    const leer = json({ limit });
    return (req: Request, res: Response, sigue: NextFunction) => leer(req, res, sigue);
  };
  app.use([`${firma}/abrir`, `${firma}/texto`], cuerpo('2kb'));
  app.use(`${firma}/firmar`, cuerpo('96kb'));
  app.useGlobalFilters(new FiltroErrores());
  app.useGlobalPipes(crearValidationPipe());
}
