/**
 * Borrado programado de documentos de titulares (spec 045, G6). Lo corre una vez al día la tarea programada de Coolify en el contenedor de la API:
 *
 *   node dist/documentos-borrado.js        # cron: 30 9 * * * (UTC; 3:30 en el centro de México)
 *
 * Usa el mismo entorno que la API (DATABASE_URL, DOCUMENTOS_S3_*). Sin el almacén configurado no hace nada. Si otra corrida tiene el candado, termina
 * sin hacer nada. A diferencia de las otras tareas, sale con 1 si algo no se pudo borrar o se pasó de los 30 días: así Coolify la marca como fallida y
 * avisa. Correrla de más o a mano es seguro.
 */
import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { hayAlerta } from './core/documentos';
import { BorradoDocumentos } from './modulos/documentos/borrado.job';

async function correr(): Promise<void> {
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['log', 'warn', 'error'] });
  try {
    const r = await app.get(BorradoDocumentos).correr();
    const log = new Logger('DocumentosBorrado');
    if (r === 'apagado') log.log('Sin DOCUMENTOS_S3_*: no hay documentos que borrar.');
    else if (r === 'ocupado') log.warn('Otra corrida tiene el candado: esta no hace nada.');
    if (hayAlerta(r)) process.exitCode = 1;
  } finally {
    await app.close();
  }
}

correr().catch((e) => {
  console.error(e);
  process.exit(1);
});
