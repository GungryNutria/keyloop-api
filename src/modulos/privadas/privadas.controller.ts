import { Controller, Get, Module } from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import { Permiso, SinPrivada } from '../../comun/decoradores';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { Privada } from '../../db/entidades';
import { PrivadaSesionDto } from '../auth/auth.dto';

@Controller('privadas')
@SinPrivada()
@Permiso('privada.elegir')
export class PrivadasController {
  constructor(private readonly contexto: ContextoSolicitud) {}

  /** Privadas visibles para el usuario: el administrador, todas las de su empresa; los demás, las asignadas. */
  @Get()
  @ApiOkResponse({ type: [PrivadaSesionDto] })
  async listar(): Promise<PrivadaSesionDto[]> {
    const filas = await this.contexto.manager().find(Privada, { select: { id: true, nombre: true }, order: { nombre: 'ASC' } });
    return filas.map((p) => ({ id: p.id, nombre: p.nombre }));
  }
}

@Module({ controllers: [PrivadasController] })
export class PrivadasModule {}
