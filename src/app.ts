import { INestApplication, VersioningType } from '@nestjs/common';
import { json, type NextFunction, type Request, type Response } from 'express';
import { ErrorApi } from './comun/error-api';
import { FiltroErrores } from './comun/filtro-errores';
import { crearValidationPipe } from './comun/validacion';

/** Configuración común de la app (la usan main.ts y las pruebas): /api, /api/v1, errores y validación. */
export function configurarApp(app: INestApplication): void {
  app.setGlobalPrefix('api');
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
  // Spec 045 (G5): la página pública de firma. Nada se guarda en caché ni sale en `Referer`, y su cuerpo tiene un tope propio, que se revisa antes que el
  // general: poco para abrir y leer; en firmar, un trazo de 5,000 puntos con un decimal.
  const firma = '/api/v1/firma';
  app.use(firma, (req: Request, res: Response, sigue: NextFunction) => {
    res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' });
    // Solo JSON: un formulario lo leería el lector general, con un tope mayor.
    sigue(req.is('application/json') === false ? new ErrorApi(415, 'FORMATO_NO_ADMITIDO', 'La solicitud debe ir en JSON.') : undefined);
  });
  // Spec 051: lo capturado en un pre-registro, sus errores y su token no se guardan en caché.
  app.use('/api/v1/pre-registros', (_req: Request, res: Response, sigue: NextFunction) => {
    res.set('Cache-Control', 'no-store');
    sigue();
  });
  // Spec 051: la página pública del pre-registro, con las mismas cabeceras. Solo JSON, menos la subida, que es un formulario.
  const registro = '/api/v1/registro';
  app.use(registro, (req: Request, res: Response, sigue: NextFunction) => {
    res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' });
    const subida = /^\/documentos\/?$/i.test(req.path);
    sigue(req.is(subida ? 'multipart/form-data' : 'application/json') === false ? new ErrorApi(415, 'FORMATO_NO_ADMITIDO', subida ? 'El archivo debe ir en un formulario.' : 'La solicitud debe ir en JSON.') : undefined);
  });
  // Spec 056 (E5): la frase la escribe una tarea desde fuera; el tope de su cuerpo se revisa antes que la llave.
  const frase = '/api/v1/frase-del-dia';
  app.use(frase, (req: Request, res: Response, sigue: NextFunction) => {
    res.set('Cache-Control', 'no-store');
    sigue(req.is('application/json') === false ? new ErrorApi(415, 'FORMATO_NO_ADMITIDO', 'La solicitud debe ir en JSON.') : undefined);
  });
  // Envuelto: si Nest ve un `jsonParser` ya puesto, no registra el suyo y las demás rutas se quedan sin cuerpo.
  const cuerpo = (limit: string) => {
    const leer = json({ limit });
    return (req: Request, res: Response, sigue: NextFunction) => leer(req, res, sigue);
  };
  app.use([`${firma}/abrir`, `${firma}/texto`], cuerpo('2kb'));
  app.use(`${firma}/firmar`, cuerpo('96kb'));
  app.use(['abrir', 'aviso', 'firma', 'terminar'].map((x) => `${registro}/${x}`), cuerpo('2kb'));
  app.use(`${registro}/datos`, cuerpo('4kb'));
  app.use(`${registro}/vehiculos`, cuerpo('16kb'));
  app.use(frase, cuerpo('2kb'));
  app.useGlobalFilters(new FiltroErrores());
  app.useGlobalPipes(crearValidationPipe());
}
