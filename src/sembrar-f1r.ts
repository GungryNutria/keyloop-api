/**
 * Agrega la extensión F1-R (spec 002) a una base que ya tiene F1, con el rol de la app.
 * Viaja compilado en la imagen: `node dist/sembrar-f1r.js` (`npm run sembrar:f1r:dist`), sin ts-node.
 * Se niega a correr con APP_ENV=production: en producción nunca hay datos de demostración.
 */
import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { cargarConfig } from './comun/config';
import { ENTIDADES } from './db/entidades';
import { NombresSnake } from './db/nombres-snake';
import { CELULARES_F1R, PASSWORD_F1R, sembrarF1R } from './db/semillas-f1r';

export async function sembrar(env: NodeJS.ProcessEnv): Promise<void> {
  if (env.APP_ENV === 'production') throw new Error('sembrar-f1r se niega a correr con APP_ENV=production.');
  const config = cargarConfig(env);
  const ds = new DataSource({
    type: 'postgres',
    url: config.databaseUrl,
    entities: ENTIDADES,
    namingStrategy: new NombresSnake(),
    uuidExtension: 'pgcrypto',
    installExtensions: false,
    synchronize: false,
  });
  await ds.initialize();
  try {
    await sembrarF1R(ds);
  } finally {
    await ds.destroy();
  }
}

if (require.main === module) {
  sembrar(process.env)
    .then(() => console.log(`F1-R sembrado: celular ${CELULARES_F1R.maria} (contraseña ${PASSWORD_F1R}) y ${CELULARES_F1R.ana} (sin cuenta: se activa con código).`))
    .catch((e: Error) => {
      console.error(e.message);
      process.exit(1);
    });
}
