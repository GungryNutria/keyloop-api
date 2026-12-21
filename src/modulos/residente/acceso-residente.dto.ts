import { Type } from 'class-transformer';
import { IsBoolean, IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength, ValidateNested } from 'class-validator';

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

/** La versión del aviso de privacidad que el cliente mostró y el `sha256` de su archivo (spec 023). */
export class AvisoPrivacidadDto {
  /** `AAAA-MM-DD`, con sufijo `-n` opcional. */
  @Matches(/^[0-9]{4}-[0-9]{2}-[0-9]{2}(-[0-9]+)?$/)
  version!: string;

  /** `sha256` en hexadecimal (minúsculas) del archivo Markdown de esa versión en keyloop-web. */
  @Matches(/^[0-9a-f]{64}$/)
  sha256!: string;
}

/** La versión de los términos y condiciones del portal que el cliente mostró y el `sha256` de su archivo (spec 025, T-5). */
export class TerminosCondicionesDto {
  /** `AAAA-MM-DD`, con sufijo `-n` opcional. */
  @Matches(/^[0-9]{4}-[0-9]{2}-[0-9]{2}(-[0-9]+)?$/)
  version!: string;

  /** `sha256` en hexadecimal (minúsculas) del archivo Markdown de esa versión en keyloop-web. */
  @Matches(/^[0-9a-f]{64}$/)
  sha256!: string;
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

  /**
   * Spec 021: la casilla "Acepto recibir avisos de pago por WhatsApp" del registro. Con `true` y `proposito: activar`, queda aceptado
   * (origen `portal`) para el celular de la cuenta en cada titular que ve, en la misma operación. Omitido o `false`: no escribe nada (opt-in
   * explícito). Con `proposito: recuperar` se ignora (los avisos se cambian en el Perfil).
   */
  @IsOptional()
  @IsBoolean()
  aceptaAvisos?: boolean;

  /**
   * Spec 023: la casilla obligatoria "He leído y acepto el aviso de privacidad". Con `proposito: activar` es **obligatorio**:
   * si falta, 400 `VALIDACION` (campo `avisoPrivacidad`, código `requerido`); si no es la versión vigente, 409 `AVISO_DESACTUALIZADO`.
   * En los dos casos la verificación no se consume. Con `proposito: recuperar` se ignora.
   */
  @IsOptional()
  @ValidateNested()
  @Type(() => AvisoPrivacidadDto)
  avisoPrivacidad?: AvisoPrivacidadDto;

  /**
   * Spec 025 (T-5): la casilla obligatoria "Acepto los términos y condiciones", con la misma regla que `avisoPrivacidad`. Con
   * `proposito: activar` es **obligatorio**: si falta, 400 `VALIDACION` (campo `terminos`, código `requerido`, junto con
   * `avisoPrivacidad` si también falta); si no es la versión vigente, 409 `TERMINOS_DESACTUALIZADOS`. En los dos casos la verificación
   * no se consume. Con `proposito: recuperar` se ignora. No son los términos del Pagar (`CrearPagoEnLineaDto.terminos`).
   */
  @IsOptional()
  @ValidateNested()
  @Type(() => TerminosCondicionesDto)
  terminos?: TerminosCondicionesDto;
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

export class EstadoAvisoPrivacidadDto {
  /** La versión vigente del aviso de privacidad. */
  vigente!: string;
  /** ¿La cuenta ya la aceptó? Con `false`, toda ruta del residente salvo `yo`, `aviso-privacidad` y `cuenta/eliminar` responde 409 `ACEPTAR_AVISO`. */
  aceptado!: boolean;
}

export class EstadoTerminosDto {
  /** La versión vigente de los términos y condiciones del portal. */
  vigente!: string;
  /** ¿La cuenta ya la aceptó? Con `false`, toda ruta del residente salvo `yo`, `aviso-privacidad`, `terminos` y `cuenta/eliminar` responde 409 `ACEPTAR_TERMINOS` (después de `ACEPTAR_AVISO`). */
  aceptado!: boolean;
}

export class YoDto {
  /** Los 10 dígitos con los que entra la cuenta. */
  celular!: string;
  titulares!: TitularBreveDto[];
  titularActivoId!: string | null;
  /** Spec 023. */
  avisoPrivacidad!: EstadoAvisoPrivacidadDto;
  /** Spec 025 (T-5). */
  terminos!: EstadoTerminosDto;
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
