import {
  Controller, Get, HttpCode, Module, Param, ParseUUIDPipe, Post, Query, Res, StreamableFile, UploadedFile, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBody, ApiConsumes, ApiOkResponse } from '@nestjs/swagger';
import type { Response } from 'express';
import { Permiso } from '../../comun/decoradores';
import { ErrorApi } from '../../comun/error-api';
import { CatalogosModule } from '../catalogos/catalogos.controller';
import { ConfirmadaDto, ConsultaImportacionDto, ImportacionFilaDto, ResumenImportacionDto } from './importacion.dto';
import { ImportacionService } from './importacion.service';
import { escribirNoCoinciden, XLSX } from './listas-xlsx';
import { construirPlantilla } from './plantilla';

/** Importar es del administrador (matriz: usuarios, roles e importación). */
@Controller('importaciones')
@Permiso('usuarios.administrar')
export class ImportacionController {
  constructor(private readonly importacion: ImportacionService) {}

  /** La plantilla con las hojas Calles, Domicilios, Titulares, Vehiculos, Tags e Historial (spec 015). */
  @Get('plantilla')
  async plantilla(@Res({ passthrough: true }) res: Response): Promise<StreamableFile> {
    res.set({ 'Content-Type': XLSX, 'Content-Disposition': 'attachment; filename="plantilla-innovaccess.xlsx"' });
    return new StreamableFile(await construirPlantilla());
  }

  /** Vista previa: no escribe en las tablas de negocio; guarda el análisis completo en `importaciones`. */
  @Post()
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', required: ['archivo'], properties: { archivo: { type: 'string', format: 'binary' } } } })
  @ApiOkResponse({ type: ResumenImportacionDto })
  @UseInterceptors(FileInterceptor('archivo', { limits: { fileSize: 15_728_640, files: 1 } }))
  vistaPrevia(@UploadedFile() archivo: { buffer: Buffer; originalname: string } | undefined, @Query() q: ConsultaImportacionDto) {
    if (!archivo) throw new ErrorApi(400, 'ARCHIVO_INVALIDO', 'Falta el archivo (campo "archivo").');
    return this.importacion.vistaPrevia(archivo.buffer, archivo.originalname, q.hoja);
  }

  @Get()
  @ApiOkResponse({ type: [ImportacionFilaDto] })
  listar() {
    return this.importacion.listar();
  }

  @Get(':id')
  @ApiOkResponse({ type: ResumenImportacionDto })
  ver(@Param('id', ParseUUIDPipe) id: string) {
    return this.importacion.ver(id);
  }

  /** Spec 058 (E2): las filas de Titulares que no entran por su domicilio, con su motivo y sus TAGs. 404 en las importaciones anteriores. */
  @Get(':id/no-coinciden.xlsx')
  async noCoinciden(@Param('id', ParseUUIDPipe) id: string, @Res({ passthrough: true }) res: Response): Promise<StreamableFile> {
    const datos = await escribirNoCoinciden(await this.importacion.noCoinciden(id));
    res.set({ 'Content-Type': XLSX, 'Content-Disposition': 'attachment; filename="no-coinciden.xlsx"' });
    return new StreamableFile(datos);
  }

  /**
   * Guarda todo en una transacción (por lotes de 1,000): si algo falla, no queda nada. 409 `IMPORTACION_RESUELTA` si esta ya se confirmó; 409
   * `IMPORTACION_DESACTUALIZADA` (`detalles: {importacionId, archivoNombre, confirmadaEn}`, la última que se guardó) si otra se confirmó después de esta
   * vista previa: no se guarda nada y hay que volver a subir el archivo.
   */
  @Post(':id/confirmar')
  @HttpCode(200)
  @ApiOkResponse({ type: ConfirmadaDto })
  confirmar(@Param('id', ParseUUIDPipe) id: string) {
    return this.importacion.confirmar(id);
  }
}

@Controller('domicilios')
export class DomiciliosController {
  constructor(private readonly importacion: ImportacionService) {}

  /** Spec 058 (E2): los domicilios activos de la privada con sus ids, para llenar `domicilio_id`. Los ids son de este ambiente. */
  @Get('catalogo.xlsx')
  @Permiso('config.administrar')
  async catalogo(@Res({ passthrough: true }) res: Response): Promise<StreamableFile> {
    const datos = await this.importacion.catalogo();
    res.set({ 'Content-Type': XLSX, 'Content-Disposition': 'attachment; filename="domicilios.xlsx"' });
    return new StreamableFile(datos);
  }
}

@Module({ imports: [CatalogosModule], controllers: [ImportacionController, DomiciliosController], providers: [ImportacionService], exports: [ImportacionService] })
export class ImportacionModule {}
