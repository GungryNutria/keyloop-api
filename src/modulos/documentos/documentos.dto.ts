import { IsIn, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { CLASES_DOCUMENTO } from '../../core/documentos';

export type ClaseDocumentoDto = 'ine' | 'comprobante_domicilio' | 'contrato_arrendamiento';

/** Campos del formulario; los archivos van en `archivo` (un PDF de hasta 10 MB) o en `fotos` (de 1 a 20, en orden de página), no en los dos. */
export class SubirDocumentoDto {
  @IsIn([...CLASES_DOCUMENTO]) clase!: 'ine' | 'comprobante_domicilio' | 'contrato_arrendamiento';
  /** El id del documento que se reemplaza (supervisor y administrador). Sin él, si ya hay uno de esa clase es 409 `DOCUMENTO_YA_EXISTE`. */
  @IsOptional() @IsUUID() reemplaza?: string;
}

export class EliminarDocumentoDto {
  /** Obligatorio (422 `MOTIVO_REQUERIDO`). */
  @IsOptional() @IsString() @MaxLength(300) motivo?: string;
}

export class PersonaDocumentoDto {
  id!: string;
  nombre!: string;
}

export class DocumentoDto {
  id!: string;
  clase!: 'ine' | 'comprobante_domicilio' | 'contrato_arrendamiento';
  /** `pdf`: se subió un PDF; `fotos`: se armó con fotos. */
  origen!: 'pdf' | 'fotos';
  /** Cuántas fotos lleva; nulo en un PDF subido. */
  paginas!: number | null;
  bytes!: number;
  subidoEn!: string;
  subidoPor!: PersonaDocumentoDto;
}

export class DocumentosTitularDto {
  /** Falso mientras el almacén no esté configurado: lo demás va vacío y no se muestra nada. */
  habilitado!: boolean;
  /** Las clases que se le pueden subir a este titular. */
  acepta!: ('ine' | 'comprobante_domicilio' | 'contrato_arrendamiento')[];
  /** Las que debe tener, según su tipo y su tenencia. */
  requeridos!: ('ine' | 'comprobante_domicilio' | 'contrato_arrendamiento')[];
  /** Las que debe tener y no están: con alguna, la ficha dice «Faltan documentos». */
  faltan!: ('ine' | 'comprobante_domicilio' | 'contrato_arrendamiento')[];
  /** Los vigentes, a lo más uno por clase. */
  documentos!: DocumentoDto[];
}

/** Spec 045 (G6): el borrado diario de lo que ya no se usa. */
export class EstadoBorradoDto {
  /** Falso mientras el almacén no esté configurado. */
  habilitado!: boolean;
  /** Nulo si nunca ha corrido. */
  ultimaCorridaEn!: string | null;
  /** De la última corrida. */
  borrados!: number;
  fallidos!: number;
  /** Lo que hoy tiene más de 30 días y sigue en el almacén. */
  vencidos!: number;
  /** Hay que revisarlo: la última corrida falló, lleva más de 48 horas sin correr o algo lleva más de 32 días. */
  alerta!: boolean;
}
