import { INestApplication } from '@nestjs/common';
import { DocumentBuilder, OpenAPIObject, SwaggerModule } from '@nestjs/swagger';
import { NOMBRE_COOKIE } from './sesion';

export function crearDocumentoOpenApi(app: INestApplication): OpenAPIObject {
  const config = new DocumentBuilder()
    .setTitle('InnovAccess API')
    .setDescription('Contrato de /api/v1. Los errores son { codigo, mensaje, campos?, detalles? }.')
    .setVersion('1')
    .addCookieAuth(NOMBRE_COOKIE)
    .addBearerAuth()
    .build();
  return SwaggerModule.createDocument(app, config);
}

/** Publica `/api/v1/openapi.json` (sin interfaz); main.ts lo llama solo fuera de producción. */
export function publicarOpenApi(app: INestApplication): void {
  SwaggerModule.setup('api/v1/docs', app, crearDocumentoOpenApi(app), { ui: false, raw: ['json'], jsonDocumentUrl: 'api/v1/openapi.json' });
}
