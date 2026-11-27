// Escribe openapi.json (el contrato que usa keyloop-web para generar sus tipos) sin necesitar base de datos.
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { writeFileSync } from 'node:fs';
import { AppModule } from './app.module';
import { configurarApp } from './app';
import { crearDocumentoOpenApi } from './comun/openapi';

async function generar(): Promise<void> {
  const app = await NestFactory.create(AppModule, { preview: true, abortOnError: false, logger: false });
  configurarApp(app);
  writeFileSync('openapi.json', JSON.stringify(crearDocumentoOpenApi(app), null, 2) + '\n');
  await app.close();
}

void generar();
