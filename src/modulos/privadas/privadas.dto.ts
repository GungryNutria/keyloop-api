import { Equals, IsInt, IsOptional, IsString, IsUUID, Length, Min } from 'class-validator';

export class CrearPrivadaDto {
  @IsString()
  @Length(1, 100)
  nombre!: string;

  @IsString()
  @Length(1, 100)
  organizacionCarga!: string;

  /** Zona horaria IANA; 400 VALIDACION (campo `zonaHoraria`) si no es válida. */
  @IsString()
  zonaHoraria!: string;

  @IsInt()
  @Min(1)
  folioInicial!: number;

  @Equals('por_tag')
  modalidadCobro!: 'por_tag';

  /** Una privada de InnovAccess a la que el usuario tiene acceso; si no existe, 404. */
  @IsOptional()
  @IsUUID()
  copiarConfiguracionDe?: string;
}

export class IdCreadoDto {
  id!: string;
}
