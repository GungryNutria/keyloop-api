/**
 * Recordatorios de pago por WhatsApp (spec 021, T-3). Lo corre cada hora la tarea programada de Coolify en el contenedor de la API:
 *
 *   node dist/recordatorios.js        # cron: 0 * * * *
 *
 * Usa el mismo entorno que la API (DATABASE_URL, RECORDATORIOS_MODO, WHATSAPP_*). Con RECORDATORIOS_MODO=apagado no hace nada. Si otra
 * corrida tiene el candado, termina sin hacer nada. Cada privada decide si le toca por su hora local; correrla de más no duplica avisos.
 * Sale con 0 salvo que no pueda arrancar (configuración o base): un fallo de Meta no es un error del proceso.
 */
import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { RecordatoriosJob } from './modulos/recordatorios/recordatorios.job';

async function correr(): Promise<void> {
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['log', 'warn', 'error'] });
  try {
    const r = await app.get(RecordatoriosJob).correr();
    const log = new Logger('Recordatorios');
    if (r === 'apagado') log.log('RECORDATORIOS_MODO=apagado: no se manda nada.');
    else if (r === 'ocupado') log.warn('Otra corrida de recordatorios tiene el candado: esta no hace nada.');
    else log.log(`Privadas revisadas: ${r.length}. ${r.map((x) => `${x.privadaId}=${x.resultado}`).join(' ')}`);
  } finally {
    await app.close();
  }
}

correr().catch((e) => {
  console.error(e);
  process.exit(1);
});
