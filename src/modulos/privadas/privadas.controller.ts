import { Body, Controller, Get, Module, Post } from '@nestjs/common';
import { ApiCreatedResponse, ApiOkResponse } from '@nestjs/swagger';
import { Permiso, SinPrivada } from '../../comun/decoradores';
import { ContextoSolicitud } from '../../db/contexto-solicitud';
import { Privada } from '../../db/entidades';
import { PrivadaSesionDto } from '../auth/auth.dto';
import { CrearPrivadaDto, IdCreadoDto } from './privadas.dto';
import { PrivadasService } from './privadas.service';

@Controller('privadas')
@SinPrivada()
@Permiso('privada.elegir')
export class PrivadasController {
  constructor(
    private readonly contexto: ContextoSolicitud,
    private readonly privadas: PrivadasService,
  ) {}

  /** Privadas visibles para el usuario: el administrador, todas las de su empresa; los demás, las asignadas. */
  @Get()
  @ApiOkResponse({ type: [PrivadaSesionDto] })
  async listar(): Promise<PrivadaSesionDto[]> {
    const filas = await this.contexto.manager().find(Privada, { select: { id: true, nombre: true }, order: { nombre: 'ASC' } });
    return filas.map((p) => ({ id: p.id, nombre: p.nombre }));
  }

  /** Alta de una privada de InnovAccess (solo administrador, REQ-3). No cambia la privada activa de la sesión. */
  @Post()
  @Permiso('privada.alta')
  @ApiCreatedResponse({ type: IdCreadoDto })
  crear(@Body() dto: CrearPrivadaDto): Promise<IdCreadoDto> {
    return this.privadas.crear(dto);
  }
}

@Module({ controllers: [PrivadasController], providers: [PrivadasService] })
export class PrivadasModule {}
