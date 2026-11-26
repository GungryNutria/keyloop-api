import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { cargarConfig } from '../comun/config';
import { NombresSnake } from './nombres-snake';

/** DataSource de la app (rol keyloop_app). Nunca sincroniza el esquema. */
export function crearDataSourceApp(url = cargarConfig(process.env).databaseUrl): DataSource {
  return new DataSource({
    type: 'postgres',
    url,
    entities: [__dirname + '/entidades/*.entity.{ts,js}'],
    synchronize: false,
    namingStrategy: new NombresSnake(),
    uuidExtension: 'pgcrypto', // gen_random_uuid() (incluido en Postgres 13+)
    installExtensions: false,
  });
}
