import { Body, Controller, Get, Module, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import { Permiso, SinPrivada } from '../../comun/decoradores';
import { CrearEmpresaDto, CrearPrivadaDto, EmpresaDto, IdCreadoDto, PrivadaEmpresaDto } from './plataforma.dto';
import { PlataformaService } from './plataforma.service';

@Controller('plataforma/empresas')
@SinPrivada()
export class PlataformaController {
  constructor(private readonly plataforma: PlataformaService) {}

  @Get()
  @Permiso('plataforma.altaEmpresa')
  @ApiOkResponse({ type: [EmpresaDto] })
  listar(): Promise<EmpresaDto[]> {
    return this.plataforma.listarEmpresas();
  }

  @Post()
  @Permiso('plataforma.altaEmpresa')
  @ApiOkResponse({ type: IdCreadoDto })
  crear(@Body() dto: CrearEmpresaDto): Promise<IdCreadoDto> {
    return this.plataforma.crearEmpresa(dto);
  }

  @Get(':id/privadas')
  @Permiso('plataforma.altaPrivada')
  @ApiOkResponse({ type: [PrivadaEmpresaDto] })
  listarPrivadas(@Param('id', ParseUUIDPipe) id: string): Promise<PrivadaEmpresaDto[]> {
    return this.plataforma.listarPrivadas(id);
  }

  @Post(':id/privadas')
  @Permiso('plataforma.altaPrivada')
  @ApiOkResponse({ type: IdCreadoDto })
  crearPrivada(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CrearPrivadaDto): Promise<IdCreadoDto> {
    return this.plataforma.crearPrivada(id, dto);
  }
}

@Module({ controllers: [PlataformaController], providers: [PlataformaService] })
export class PlataformaModule {}
