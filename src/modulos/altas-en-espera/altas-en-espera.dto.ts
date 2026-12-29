import { IsIn, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { DocumentosTitularDto } from '../documentos/documentos.dto';

/** Spec 050: lo que se sabe del alta mientras se suben sus documentos. Se manda otra vez si cambia (p. ej. la tenencia en el paso 1). */
export class PrepararAltaDto {
  @IsIn(['residente', 'proveedor', 'escolar', 'visita_programada', 'personal_especial']) tipo!: 'residente' | 'proveedor' | 'escolar' | 'visita_programada' | 'personal_especial';
  /** Decide si se pide el contrato de arrendamiento (`inquilino`). Sin ella no se pide, pero se acepta. */
  @IsOptional() @IsIn(['propietario', 'inquilino']) tenencia?: 'propietario' | 'inquilino' | null;
  @IsOptional() @IsString() @MaxLength(120) nombre?: string | null;
  @IsOptional() @IsUUID() unidadId?: string | null;
}

/**
 * La lista del alta: la forma de la del titular (`firmas`, `firmasPendientes` y `enlaceFirma` van vacíos en la F1) más su vencimiento. Pasado
 * `venceEn` (`vencida`), lo subido ya no cuenta: `documentos` va vacío, `faltan` son todos los requeridos y `vencidos` dice qué se había subido y
 * hay que volver a subir, en un alta con otro `altaId`.
 */
export class DocumentosAltaDto extends DocumentosTitularDto {
  /** Nulo solo con el almacén apagado. */
  venceEn!: string | null;
  vencida!: boolean;
  /** Las clases que se subieron y vencieron sin ligarse; vacío mientras no vence. */
  vencidos!: ('ine' | 'comprobante_domicilio' | 'contrato_arrendamiento' | 'adicional')[];
}
