import { Logger, Module } from '@nestjs/common';
import { TitularesModule } from '../titulares/titulares.controller';
import { AccesoResidenteController } from './acceso-residente.controller';
import { AccesoResidenteService } from './acceso-residente.service';
import type { Config } from '../../comun/config';
import { CONFIG } from '../../db/db.module';
import { documentosLegales } from './documentos-legales.provider';
import { ENVIADOR_CODIGO, EnviadorCodigo, enviadorRegistro, enviadorWhatsapp } from './codigo';
import { ResidenteController } from './residente.controller';
import { ResidenteService } from './residente.service';

/**
 * El enviador sale de CODIGO_MODO (spec 020): `registro` (dev) o `whatsapp`. Sin modo y con las rutas encendidas la API
 * no arranca en lugar de caer en `registro` (la config ya lo prohíbe en producción). Con las rutas apagadas nunca se llama.
 * Spec 031: con `ninguno` no hay código que mandar; el servicio ya responde 404 en las rutas de código y este enviador falla si
 * alguien lo llama por error (nunca cae en `registro`).
 */
export function enviadorPara(c: Config): EnviadorCodigo {
  if (c.codigoModo === 'registro') return enviadorRegistro;
  if (c.codigoModo === 'ninguno') {
    if (c.residentesHabilitado) new Logger('ResidenteModule').warn('CODIGO_MODO=ninguno: el portal de residentes entra sin código de verificación (solo desarrollo).');
    return async () => {
      throw new Error('CODIGO_MODO=ninguno no manda códigos.');
    };
  }
  const plantilla = c.whatsapp?.plantilla;
  if (c.codigoModo === 'whatsapp' && c.whatsapp && plantilla) return enviadorWhatsapp({ ...c.whatsapp, plantilla });
  if (c.residentesHabilitado) throw new Error('RESIDENTES_HABILITADO exige un CODIGO_MODO con proveedor real y no hay ninguno configurado.');
  return async () => {
    throw new Error('No hay proveedor del código configurado (CODIGO_MODO).');
  };
}

/** App de residentes (spec 002, ADR 0003): `/api/v1/residente/*`, apagado si RESIDENTES_HABILITADO es falso. */
@Module({
  imports: [TitularesModule],
  controllers: [AccesoResidenteController, ResidenteController],
  providers: [AccesoResidenteService, ResidenteService, documentosLegales, { provide: ENVIADOR_CODIGO, inject: [CONFIG], useFactory: (c: Config): EnviadorCodigo => enviadorPara(c) }],
  exports: [AccesoResidenteService],
})
export class ResidenteModule {}
