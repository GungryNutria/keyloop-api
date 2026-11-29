import { IsIn, IsString, IsUUID, Matches, MaxLength, MinLength } from 'class-validator';

const PROPOSITOS = ['activar', 'recuperar'] as const;

export class CorreoDto {
  /** El formato se valida en el servicio (REQ-R4) para responder con `campos`. */
  @IsString()
  @MaxLength(254)
  correo!: string;
}

export class SolicitarCodigoDto extends CorreoDto {
  @IsIn(PROPOSITOS)
  proposito!: 'activar' | 'recuperar';
}

export class VerificarCodigoDto extends SolicitarCodigoDto {
  @Matches(/^\d{6}$/)
  codigo!: string;
}

export class CrearContrasenaDto extends SolicitarCodigoDto {
  /** La que devolvió `POST /residente/acceso/verificar`: vale 15 minutos y una sola vez. */
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  verificacion!: string;

  /** 8 a 128 caracteres y al menos un dígito (REQ-R21); el servicio responde cuál regla falla. */
  @IsString()
  @MaxLength(1000)
  contrasena!: string;
}

export class EntrarResidenteDto extends CorreoDto {
  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  contrasena!: string;
}

export class ElegirTitularDto {
  @IsUUID()
  titularId!: string;
}

export class SiguientePasoDto {
  siguiente!: 'contrasena' | 'codigo' | 'no_registrado';
  /** Solo con `codigo`. */
  correoEnmascarado?: string;
  reenviarEnSegundos?: number;
  venceEnSegundos?: number;
}

export class CodigoEnviadoDto {
  correoEnmascarado!: string;
  reenviarEnSegundos!: number;
  venceEnSegundos!: number;
}

export class VerificacionDto {
  verificacion!: string;
}

export class TitularBreveDto {
  id!: string;
  nombre!: string;
  privada!: { id: string; nombre: string };
  /** Clave de la unidad, p. ej. `UNO-B-204`. */
  unidad!: string | null;
}

export class YoDto {
  correo!: string;
  titulares!: TitularBreveDto[];
  titularActivoId!: string | null;
}

export class SesionResidenteDto extends YoDto {
  /** Token opaco: va en `Authorization: Bearer <token>`. La app lo guarda en el almacén seguro del sistema. */
  token!: string;
  requiereElegirTitular!: boolean;
}
