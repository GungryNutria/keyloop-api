import { IsIn, IsInt, IsOptional, IsString, IsUUID, Length, Min } from 'class-validator';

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

  /** Spec 008 (R-1, P-18): `por_tag` o `por_unidad` (cuota por casa). Una privada nueva no tiene casas que inicializar. */
  @IsIn(['por_tag', 'por_unidad'])
  modalidadCobro!: 'por_tag' | 'por_unidad';

  /** Una privada de InnovAccess a la que el usuario tiene acceso; si no existe, 404. */
  @IsOptional()
  @IsUUID()
  copiarConfiguracionDe?: string;
}

export class IdCreadoDto {
  id!: string;
}
