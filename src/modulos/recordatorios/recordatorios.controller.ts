import { Controller, Get, Module, Query } from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import type { Config } from '../../comun/config';
import { Permiso } from '../../comun/decoradores';
import { CONFIG } from '../../db/db.module';
import { CobroModule } from '../cobro/cobro.controller';
import { ENVIADOR_AVISO, enviadorAvisoPara } from './enviador-aviso';
import { RecordatoriosJob } from './recordatorios.job';
import { ConsultaResumenRecordatoriosDto, ResumenRecordatoriosDto } from './recordatorios.dto';
import { RecordatoriosService } from './recordatorios.service';

/** Recordatorios de pago por WhatsApp (spec 021). El cajero no ve el resumen (mockup 11): 403. */
@Controller('recordatorios')
export class RecordatoriosController {
  constructor(private readonly recordatorios: RecordatoriosService) {}

  /** Lo que dejó la corrida del día (por omisión, hoy en la zona de la privada activa). */
  @Get('resumen')
  @Permiso('recordatorios.ver')
  @ApiOkResponse({ type: ResumenRecordatoriosDto })
  resumen(@Query() q: ConsultaResumenRecordatoriosDto): Promise<ResumenRecordatoriosDto> {
    return this.recordatorios.resumen(q.fecha);
  }
}

/**
 * El job (`RecordatoriosJob`) vive aquí para que la CLI `recordatorios.js` lo tome del mismo contenedor de Nest que la API
 * (`NestFactory.createApplicationContext(AppModule)`), con el cobro y el enviador `ENVIADOR_AVISO` de RECORDATORIOS_MODO.
 */
@Module({
  imports: [CobroModule],
  controllers: [RecordatoriosController],
  providers: [RecordatoriosService, RecordatoriosJob, { provide: ENVIADOR_AVISO, inject: [CONFIG], useFactory: (c: Config) => enviadorAvisoPara(c) }],
})
export class RecordatoriosModule {}
