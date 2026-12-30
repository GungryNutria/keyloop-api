/**
 * Purga de altas en espera (spec 050, D2): lo que se subió en un alta que nunca se terminó se borra al vencer (24 h en la caja, 48 h en un pre-registro). La corre cada hora
 * la tarea programada de Coolify en el contenedor de la API:
 *
 *   node dist/altas-purga.js        # cron: 15 * * * *
 *
 * Usa el mismo entorno que la API (DATABASE_URL, DOCUMENTOS_S3_*). Sin el almacén configurado igual deja las anclas vencidas sin datos personales.
 * Si otra corrida tiene el candado, termina sin hacer nada. Sale con 1 si algún objeto no se pudo borrar (se reintenta en la siguiente corrida).
 * Correrla de más o a mano es seguro.
 */
import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { PurgaAltasEnEspera } from './modulos/altas-en-espera/purga.job';

async function correr(): Promise<void> {
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['log', 'warn', 'error'] });
  try {
    const r = await app.get(PurgaAltasEnEspera).correr();
    if (r === 'ocupado') new Logger('AltasPurga').warn('Otra corrida tiene el candado: esta no hace nada.');
    else if (r.fallidos > 0) process.exitCode = 1;
  } finally {
    await app.close();
  }
}

correr().catch((e) => {
  console.error(e);
  process.exit(1);
});
