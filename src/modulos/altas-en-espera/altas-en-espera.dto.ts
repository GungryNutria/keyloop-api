import { IsIn, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { DocumentosTitularDto } from '../documentos/documentos.dto';

/**
 * Spec 050: lo que se sabe del alta mientras se suben sus documentos y se firma. Se manda otra vez si cambia (p. ej. la tenencia en el paso 1). El nombre
 * y la unidad salen impresos junto a la firma: deben ser los mismos con los que se da de alta, en cualquier tipo; si cambian, hay que firmar otra vez.
 */
export class PrepararAltaDto {
  @IsIn(['residente', 'proveedor', 'escolar', 'visita_programada', 'personal_especial']) tipo!: 'residente' | 'proveedor' | 'escolar' | 'visita_programada' | 'personal_especial';
  /** Decide si se pide el contrato de arrendamiento (`inquilino`). Sin ella no se pide, pero se acepta. */
  @IsOptional() @IsIn(['propietario', 'inquilino']) tenencia?: 'propietario' | 'inquilino' | null;
  @IsOptional() @IsString() @MaxLength(120) nombre?: string | null;
  @IsOptional() @IsUUID() unidadId?: string | null;
}

/**
 * La lista del alta: la forma de la del titular más su vencimiento. `firmas` trae solo lo que se le ligaría al titular con el tipo, el nombre y la unidad
 * de ahora; lo demás sale en `firmasPendientes` con su `motivo`. Pasado
 * `venceEn` (`vencida`), lo subido y lo firmado ya no cuentan: `documentos` va vacío, `faltan` son todos los requeridos y `vencidos` dice qué se había subido y
 * hay que volver a subir, en un alta con otro `altaId`.
 */
export class DocumentosAltaDto extends DocumentosTitularDto {
  /** Nulo solo con el almacén apagado. */
  venceEn!: string | null;
  vencida!: boolean;
  /** Las clases que se subieron y vencieron sin ligarse; vacío mientras no vence. */
  vencidos!: ('ine' | 'comprobante_domicilio' | 'contrato_arrendamiento' | 'adicional')[];
}
