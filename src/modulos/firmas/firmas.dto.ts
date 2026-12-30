import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsArray, IsBoolean, IsIn, IsNumber, IsObject, IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength, ValidateNested } from 'class-validator';
import { SHA256_HEX } from '../../core/aviso-privacidad';
import { CLASES_FIRMA } from '../../core/textos-firma';

/** El texto que se lee y se firma, ya con los datos de la privada. */
export class TextoFirmaDto {
  clase!: 'aviso_privacidad' | 'reglamento';
  titulo!: string;
  version!: string;
  /** De ejemplo: nunca sale en producción. */
  borrador!: boolean;
  /** Markdown: títulos, párrafos, listas, citas, negritas y ligas; se pinta igual que el aviso del portal. */
  texto!: string;
  /** SHA-256 de `texto`: se manda de vuelta al firmar. */
  huella!: string;
}

export class DatosImpresosDto {
  nombre!: string;
  /** Nulo si no tiene casa registrada. */
  domicilio!: string | null;
}

/** Solo en la caja, con sesión: la página pública del celular nunca lo lleva. */
export class TextoFirmaCajaDto extends TextoFirmaDto {
  /** Lo que irá en el PDF junto a la firma, de la misma función que lo imprime. */
  impreso!: DatosImpresosDto;
  /** De esos datos y de quien atiende: se manda de vuelta al firmar. */
  huellaImpreso!: string;
}

export class TrazoDto {
  /** Lo que mide el recuadro donde se firmó. */
  @IsNumber() ancho!: number;
  @IsNumber() alto!: number;
  /** Líneas de puntos `[x, y]`, desde arriba a la izquierda. Sin tiempos ni presión. Hasta 5,000 puntos. */
  @ApiProperty({ type: 'array', items: { type: 'array', items: { type: 'array', items: { type: 'number' } } } })
  @IsArray() lineas!: number[][][];
}

/** Lo común a firmar en la caja y en el celular. Sin exportar: en el contrato sale dentro de cada uno. */
class EnvioFirma {
  @IsIn([...CLASES_FIRMA]) clase!: 'aviso_privacidad' | 'reglamento';
  /** La versión y la huella que devolvió `GET …/firmas/:clase/texto`: debe ser exactamente lo que se mostró. */
  @IsString() version!: string;
  @Matches(SHA256_HEX, { message: 'debe ser la huella del texto' }) huella!: string;
  /** Se mostró hasta el final; si no, 422 `LECTURA_INCOMPLETA`. */
  @IsBoolean() leidoCompleto!: boolean;
  @ValidateNested() @Type(() => TrazoDto) trazo!: TrazoDto;
}

/** En la caja. */
export class FirmarDto extends EnvioFirma {
  /** La que devolvió `GET …/firmas/:clase/texto`: si alguien corrigió el nombre o la casa desde entonces, o atiende otra persona, 409 `DATOS_CAMBIARON`. */
  @Matches(SHA256_HEX, { message: 'debe ser la huella de los datos impresos' }) huellaImpreso!: string;
}

export class ImprimirFirmaDto {
  @IsIn([...CLASES_FIRMA]) clase!: 'aviso_privacidad' | 'reglamento';
}

/** Campos del formulario; los archivos van en `archivo` o en `fotos`, con los mismos límites que los demás documentos. */
export class FirmaEnPapelDto {
  /** `firmasPendientes[].impreso.id`. Sin él, o si no es de esta persona, 409 `SIN_IMPRIMIR`. Al reemplazar no hace falta. */
  @IsOptional() @IsUUID() impresionId?: string;
  /** El `documentoId` del firmado en papel que se corrige (supervisor y administrador). */
  @IsOptional() @IsUUID() reemplaza?: string;
}

// --- en el celular (G5) ---

export class DocumentoPorFirmarDto {
  clase!: 'aviso_privacidad' | 'reglamento';
  titulo!: string;
}

export class EnlaceCreadoDto {
  /** El de `enlaceFirma.id` en la lista: si ahí sale otro, alguien pidió uno nuevo. */
  id!: string;
  /** Para el QR, `/firma#<token>`. No se puede volver a consultar. */
  token!: string;
  venceEn!: string;
  documentos!: DocumentoPorFirmarDto[];
}

export class AbrirEnCelularDto {
  /** Lo que sigue a `#` en la dirección. */
  @IsString() @MaxLength(200) token!: string;
}

export class LeerEnCelularDto extends AbrirEnCelularDto {
  @IsIn([...CLASES_FIRMA]) clase!: 'aviso_privacidad' | 'reglamento';
}

/** Lo que la persona tenía en pantalla junto a la firma, tal como se lo dio la API. */
export class MostradoDto {
  /** El completo (`datos.nombre` del registro) o el abreviado (`nombre` de `POST /firma/abrir`). */
  @IsString() @MinLength(1) @MaxLength(300) nombre!: string;
  /** La clave de su casa; nula si la pantalla decía que no tiene. Ausente si la pantalla no la enseña. */
  @IsOptional() @IsString() @MaxLength(60) unidad?: string | null;
}

export class FirmarEnCelularDto extends EnvioFirma {
  @IsString() @MaxLength(200) token!: string;
  /** Si no es lo que se va a imprimir, 409 `DATOS_CAMBIARON` y no se guarda nada. */
  @IsOptional() @IsObject() @ValidateNested() @Type(() => MostradoDto) mostrado?: MostradoDto;
}

export class DocumentoCelularDto extends DocumentoPorFirmarDto {
  /** De ejemplo: nunca sale en producción. */
  borrador!: boolean;
}

export class FirmaCelularDto {
  /** Incompleto a propósito: «María E.». */
  nombre!: string;
  privada!: string;
  venceEn!: string;
  /** Lo que falta, en orden. */
  documentos!: DocumentoCelularDto[];
}
