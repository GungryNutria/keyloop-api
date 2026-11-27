import { IsString, IsUUID, MaxLength, MinLength } from 'class-validator';

export class LoginDto {
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  usuario!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(200)
  contrasena!: string;
}

export class CambiarContrasenaDto {
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  actual!: string;

  /** Mínimo 12 caracteres. */
  @IsString()
  @MinLength(12)
  @MaxLength(200)
  nueva!: string;
}

export class ContrasenaCambiadaDto {
  /** Cuántas sesiones más del usuario se cerraron (la actual sigue abierta). */
  sesionesCerradas!: number;
}

export class ElegirPrivadaDto {
  @IsUUID()
  privadaId!: string;
}

export class UsuarioSesionDto {
  id!: string;
  nombre!: string;
  rol!: 'administrador' | 'supervisor' | 'cajero' | 'operador';
}

export class EmpresaSesionDto {
  id!: string;
  nombre!: string;
}

export class PrivadaSesionDto {
  id!: string;
  nombre!: string;
}

export class PrivadaActivaDto {
  id!: string;
  nombre!: string;
  tieneLogo!: boolean;
}

export class SesionVistaDto {
  usuario!: UsuarioSesionDto;
  /** Nulo para el operador de la plataforma. */
  empresa!: EmpresaSesionDto | null;
  privadas!: PrivadaSesionDto[];
  privadaActiva!: PrivadaActivaDto | null;
  requiereElegirPrivada!: boolean;
}
