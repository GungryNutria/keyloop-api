import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { cargarConfig } from '../comun/config';
import { NombresSnake } from './nombres-snake';

/** DataSource de migraciones (rol dueño keyloop_owner); es el que usa el CLI de TypeORM. */
export default new DataSource({
  type: 'postgres',
  url: cargarConfig(process.env).databaseUrlMigraciones,
  entities: [__dirname + '/entidades/*.entity.{ts,js}'],
  migrations: [__dirname + '/migraciones/*.{ts,js}'],
  synchronize: false,
  namingStrategy: new NombresSnake(),
  uuidExtension: 'pgcrypto', // gen_random_uuid() (incluido en Postgres 13+)
  installExtensions: false,
});
