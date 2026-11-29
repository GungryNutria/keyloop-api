import { Module } from '@nestjs/common';
import { AccesoResidenteController } from './acceso-residente.controller';
import { AccesoResidenteService } from './acceso-residente.service';
import { ENVIADOR_CODIGO, enviadorRegistro } from './codigo';

/** App de residentes (spec 002, ADR 0003): `/api/v1/residente/*`, apagado si RESIDENTES_HABILITADO es falso. */
@Module({
  controllers: [AccesoResidenteController],
  providers: [AccesoResidenteService, { provide: ENVIADOR_CODIGO, useValue: enviadorRegistro }],
  exports: [AccesoResidenteService],
})
export class ResidenteModule {}
