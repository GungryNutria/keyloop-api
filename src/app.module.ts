import { Module } from '@nestjs/common';
import { SaludModule } from './modulos/salud/salud.module';

@Module({ imports: [SaludModule] })
export class AppModule {}
