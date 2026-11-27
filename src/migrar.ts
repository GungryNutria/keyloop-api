// Corre las migraciones pendientes con el rol dueño (DATABASE_URL_MIGRACIONES) y termina. Lo usa el contenedor antes de arrancar la API.
import 'reflect-metadata';
import migraciones from './db/data-source-migraciones';

async function migrar(): Promise<void> {
  await migraciones.initialize();
  try {
    const aplicadas = await migraciones.runMigrations({ transaction: 'each' });
    console.log(aplicadas.length ? `Migraciones aplicadas: ${aplicadas.map((m) => m.name).join(', ')}` : 'Sin migraciones pendientes.');
  } finally {
    await migraciones.destroy();
  }
}

migrar().catch((e) => {
  console.error(e);
  process.exit(1);
});
