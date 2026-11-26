import { Type } from 'class-transformer';
import { Equals, IsInt, IsOptional, IsString, IsUUID, Length, Matches, Min, MinLength, ValidateNested } from 'class-validator';
import { REGEX_USUARIO } from '../usuarios/usuarios.dto';

export class PrimerAdminDto {
  @Matches(REGEX_USUARIO, { message: 'minúsculas, números, punto, guion o guion bajo (3 a 50)' })
  usuario!: string;

  @IsString()
  @Length(1, 100)
  nombre!: string;

  @IsString()
  @MinLength(10)
  contrasenaInicial!: string;
}

export class CrearEmpresaDto {
  @IsString()
  @Length(1, 100)
  nombre!: string;

  @ValidateNested()
  @Type(() => PrimerAdminDto)
  admin!: PrimerAdminDto;
}

export class CrearPrivadaDto {
  @IsString()
  @Length(1, 100)
  nombre!: string;

  @IsString()
  @Length(1, 100)
  organizacionCarga!: string;

  @IsString()
  zonaHoraria!: string;

  @IsInt()
  @Min(1)
  folioInicial!: number;

  @Equals('por_tag')
  modalidadCobro!: 'por_tag';

  @IsOptional()
  @IsUUID()
  copiarConfiguracionDe?: string;
}

export class EmpresaDto {
  id!: string;
  nombre!: string;
  estado!: string;
}

export class PrivadaEmpresaDto {
  id!: string;
  nombre!: string;
  estado!: string;
  organizacionCarga!: string;
}

export class IdCreadoDto {
  id!: string;
}
