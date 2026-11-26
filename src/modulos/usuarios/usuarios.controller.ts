import { Body, Controller, Get, Module, ParseUUIDPipe, Param, Patch, Post } from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import { Permiso, SinPrivada } from '../../comun/decoradores';
import { CrearUsuarioDto, EditarUsuarioDto, UsuarioDto } from './usuarios.dto';
import { UsuariosService } from './usuarios.service';

/** Usuarios de la empresa del administrador (REQ-50, REQ-122). */
@Controller('usuarios')
@SinPrivada()
@Permiso('usuarios.administrar')
export class UsuariosController {
  constructor(private readonly usuarios: UsuariosService) {}

  @Get()
  @ApiOkResponse({ type: [UsuarioDto] })
  listar(): Promise<UsuarioDto[]> {
    return this.usuarios.listar();
  }

  @Post()
  @ApiOkResponse({ type: UsuarioDto })
  crear(@Body() dto: CrearUsuarioDto): Promise<UsuarioDto> {
    return this.usuarios.crear(dto);
  }

  @Patch(':id')
  @ApiOkResponse({ type: UsuarioDto })
  editar(@Param('id', ParseUUIDPipe) id: string, @Body() dto: EditarUsuarioDto): Promise<UsuarioDto> {
    return this.usuarios.editar(id, dto);
  }
}

@Module({ controllers: [UsuariosController], providers: [UsuariosService] })
export class UsuariosModule {}
