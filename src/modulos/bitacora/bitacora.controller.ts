import { Controller, Get, Query } from '@nestjs/common';
import { ApiOkResponse } from '@nestjs/swagger';
import { Permiso } from '../../comun/decoradores';
import { ConsultaBitacoraDto, PaginaBitacoraDto } from './bitacora.dto';
import { BitacoraService } from './bitacora.service';

@Controller('bitacora')
@Permiso('bitacora.ver')
export class BitacoraController {
  constructor(private readonly bitacora: BitacoraService) {}

  @Get()
  @ApiOkResponse({ type: PaginaBitacoraDto })
  listar(@Query() q: ConsultaBitacoraDto): Promise<PaginaBitacoraDto> {
    return this.bitacora.listar(q);
  }
}
