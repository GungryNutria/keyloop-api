import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { cargarConfig } from '../comun/config';

/** DataSource de migraciones (rol dueño keyloop_owner); es el que usa el CLI de TypeORM. */
export default new DataSource({
  type: 'postgres',
  url: cargarConfig(process.env).databaseUrlMigraciones,
  entities: [__dirname + '/entidades/*.entity.{ts,js}'],
  migrations: [__dirname + '/migraciones/*.{ts,js}'],
  synchronize: false,
});
