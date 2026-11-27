// Siembra el escenario ficticio F1 (spec 001) con el rol de la app (las políticas de RLS son TO keyloop_app). Se niega con APP_ENV=production.
import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { cargarConfig } from '../src/comun/config';
import { ENTIDADES } from '../src/db/entidades';
import { NombresSnake } from '../src/db/nombres-snake';
import { sembrarF1 } from '../test/escenarios/f1';

async function main(): Promise<void> {
  if (process.env.APP_ENV === 'production') {
    console.error('sembrar:f1 se niega a correr con APP_ENV=production.');
    process.exit(1);
  }
  const config = cargarConfig(process.env);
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
    const ids = await sembrarF1(ds);
    console.log(`F1 sembrado: ${Object.keys(ids.titulares).length} titulares, ${Object.keys(ids.tags).length} TAGs, ${Object.keys(ids.usuarios).length} usuarios.`);
  } finally {
    await ds.destroy();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
