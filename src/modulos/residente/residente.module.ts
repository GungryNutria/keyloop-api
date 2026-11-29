import { Module } from '@nestjs/common';
import { TitularesModule } from '../titulares/titulares.controller';
import { AccesoResidenteController } from './acceso-residente.controller';
import { AccesoResidenteService } from './acceso-residente.service';
import { ENVIADOR_CODIGO, enviadorRegistro } from './codigo';
import { ResidenteController } from './residente.controller';
import { ResidenteService } from './residente.service';

/** App de residentes (spec 002, ADR 0003): `/api/v1/residente/*`, apagado si RESIDENTES_HABILITADO es falso. */
@Module({
  imports: [TitularesModule],
  controllers: [AccesoResidenteController, ResidenteController],
  providers: [AccesoResidenteService, ResidenteService, { provide: ENVIADOR_CODIGO, useValue: enviadorRegistro }],
  exports: [AccesoResidenteService],
})
export class ResidenteModule {}
