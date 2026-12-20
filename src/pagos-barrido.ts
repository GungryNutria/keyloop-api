/**
 * Barrido del pago en línea (spec 020 F2, T-3; Q9). Lo corre cada 15 minutos la tarea programada de Coolify en el contenedor de la API:
 *
 *   node dist/pagos-barrido.js        # cron: 0,15,30,45 * * * *
 *
 * Usa el mismo entorno que la API (DATABASE_URL, PAGOS_EN_LINEA_MODO, OPENPAY_*). Con PAGOS_EN_LINEA_MODO=apagado no hace nada. Si otra
 * corrida tiene el candado, termina sin hacer nada. Sale con 0 salvo que no pueda arrancar (configuración o base): un fallo de Openpay
 * con un pago no es un error del proceso (lo reintenta la siguiente corrida y queda en el log).
 */
import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { BarridoPagos } from './modulos/pagos/barrido';

async function correr(): Promise<void> {
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['log', 'warn', 'error'] });
  try {
    const r = await app.get(BarridoPagos).correr();
    const log = new Logger('PagosBarrido');
    if (r === 'apagado') log.log('PAGOS_EN_LINEA_MODO=apagado: no hay nada que conciliar.');
    else if (r === 'ocupado') log.warn('Otra corrida del barrido tiene el candado: esta no hace nada.');
    else log.log(`Barrido de pagos en línea: ${Object.entries(r).map(([k, n]) => `${k}=${n}`).join(' ') || 'nada que conciliar'}.`);
  } finally {
    await app.close();
  }
}

correr().catch((e) => {
  console.error(e);
  process.exit(1);
});
