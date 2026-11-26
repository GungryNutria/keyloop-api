import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { configurarApp } from './app';
import { cargarConfig } from './comun/config';

async function arrancar(): Promise<void> {
  const config = cargarConfig(process.env);
  const app = await NestFactory.create(AppModule);
  configurarApp(app);
  await app.listen(config.puerto);
}

void arrancar();
