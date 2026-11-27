/**
 * Siembra el escenario ficticio F1 (spec 001) con el rol de la app (las políticas de RLS son TO keyloop_app).
 * Viaja compilado en la imagen: `node dist/sembrar-f1.js` (`npm run sembrar:f1:dist`), sin ts-node.
 * Solo corre cuando APP_ENV es distinto de `production` (y está definido): en producción nunca hay datos de demostración.
 */
import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { cargarConfig } from './comun/config';
import { ENTIDADES } from './db/entidades';
import { NombresSnake } from './db/nombres-snake';
import { IdsF1, sembrarF1 } from './db/semillas-f1';

export async function sembrar(env: NodeJS.ProcessEnv): Promise<IdsF1> {
  if (env.APP_ENV === 'production') throw new Error('sembrar-f1 se niega a correr con APP_ENV=production.');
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
    return await sembrarF1(ds);
  } finally {
    await ds.destroy();
  }
}

if (require.main === module) {
  sembrar(process.env)
    .then((ids) => console.log(`F1 sembrado: ${Object.keys(ids.titulares).length} titulares, ${Object.keys(ids.tags).length} TAGs, ${Object.keys(ids.usuarios).length} usuarios.`))
    .catch((e: Error) => {
      console.error(e.message);
      process.exit(1);
    });
}
