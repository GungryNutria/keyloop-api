import { IsIn, IsString, IsUUID, Matches, MaxLength, MinLength } from 'class-validator';

const PROPOSITOS = ['activar', 'recuperar'] as const;

export class CelularDto {
  /**
   * Celular de México con el que se identifica la cuenta (spec 020): 10 dígitos; admite espacios, guiones, paréntesis
   * y la lada `52`/`+52`/`521`. El formato se valida en el servicio para responder con `campos`.
   */
  @IsString()
  @MaxLength(30)
  celular!: string;
}

export class SolicitarCodigoDto extends CelularDto {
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

export class EntrarResidenteDto extends CelularDto {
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
  /** Solo con `codigo`: a dónde se mandó el código por WhatsApp (`••• ••• 4567`). */
  celularEnmascarado?: string;
  reenviarEnSegundos?: number;
  venceEnSegundos?: number;
}

export class CodigoEnviadoDto {
  /** `••• ••• 4567`. */
  celularEnmascarado!: string;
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
  /** Los 10 dígitos con los que entra la cuenta. */
  celular!: string;
  titulares!: TitularBreveDto[];
  titularActivoId!: string | null;
}

export class SesionResidenteDto extends YoDto {
  /**
   * Token opaco de la app: va en `Authorization: Bearer <token>` y la app lo guarda en el almacén seguro del sistema.
   * No viene cuando la petición trae `Origin` igual al de la web: entonces la sesión va en la cookie HttpOnly
   * `__Host-keyloop-residente` (spec 020).
   */
  token?: string;
  requiereElegirTitular!: boolean;
}
