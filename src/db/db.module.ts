import { Global, Inject, Module, OnApplicationShutdown } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { cargarConfig, Config } from '../comun/config';
import { AccesoDb } from './acceso';
import { AccesoResidenteDb } from './acceso-residente';
import { PurgaAltasDb } from './altas-en-espera';
import { ContextoSolicitud } from './contexto-solicitud';
import { crearDataSourceApp } from './data-source';
import { BorradoDb } from './documentos-borrado';
import { EnlacesFirmaDb } from './enlaces-firma';
import { EnlacesPreRegistroDb } from './enlaces-pre-registro';
import { FraseDb } from './frase';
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
    EnlacesFirmaDb,
    EnlacesPreRegistroDb,
    PurgaAltasDb,
    FraseDb,
  ],
  exports: [CONFIG, DataSource, AccesoDb, AccesoResidenteDb, ContextoSolicitud, TareaDb, PagosDb, BorradoDb, EnlacesFirmaDb, EnlacesPreRegistroDb, PurgaAltasDb, FraseDb],
})
export class DbModule implements OnApplicationShutdown {
  constructor(@Inject(DataSource) private readonly ds: DataSource) {}

  async onApplicationShutdown(): Promise<void> {
    if (this.ds.isInitialized) await this.ds.destroy();
  }
}
