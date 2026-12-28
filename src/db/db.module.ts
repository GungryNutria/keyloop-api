import { Global, Inject, Module, OnApplicationShutdown } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { cargarConfig, Config } from '../comun/config';
import { AccesoDb } from './acceso';
import { AccesoResidenteDb } from './acceso-residente';
import { ContextoSolicitud } from './contexto-solicitud';
import { crearDataSourceApp } from './data-source';
import { BorradoDb } from './documentos-borrado';
import { PagosDb } from './pagos';
import { TareaDb } from './tarea';

export const CONFIG = 'CONFIG';

@Global()
@Module({
  providers: [
    { provide: CONFIG, useFactory: (): Config => cargarConfig(process.env) },
    {
      provide: DataSource,
      inject: [CONFIG],
      useFactory: async (config: Config) => crearDataSourceApp(config.databaseUrl).initialize(),
    },
    AccesoDb,
    AccesoResidenteDb,
    ContextoSolicitud,
    TareaDb,
    PagosDb,
    BorradoDb,
  ],
  exports: [CONFIG, DataSource, AccesoDb, AccesoResidenteDb, ContextoSolicitud, TareaDb, PagosDb, BorradoDb],
})
export class DbModule implements OnApplicationShutdown {
  constructor(@Inject(DataSource) private readonly ds: DataSource) {}

  async onApplicationShutdown(): Promise<void> {
    if (this.ds.isInitialized) await this.ds.destroy();
  }
}
