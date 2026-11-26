import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { cargarConfig } from '../comun/config';

/** DataSource de la app (rol keyloop_app). Nunca sincroniza el esquema. */
export function crearDataSourceApp(url = cargarConfig(process.env).databaseUrl): DataSource {
  return new DataSource({
    type: 'postgres',
    url,
    entities: [__dirname + '/entidades/*.entity.{ts,js}'],
    synchronize: false,
  });
}
