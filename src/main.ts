import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { configurarApp } from './app';
import { cargarConfig } from './comun/config';
import { publicarOpenApi } from './comun/openapi';

async function arrancar(): Promise<void> {
  const config = cargarConfig(process.env);
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  // La IP real del cliente (límites de la app de residentes) pasa por Traefik y nginx: `req.ip` solo es fiable con los saltos de confianza.
  app.set('trust proxy', config.confiarProxies);
  configurarApp(app);
  if (config.appEnv !== 'production') publicarOpenApi(app);
  await app.listen(config.puerto);
}

void arrancar();
