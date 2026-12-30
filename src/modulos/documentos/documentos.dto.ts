import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { CLASES_DOCUMENTO, MAX_DESCRIPCION } from '../../core/documentos';

export type ClaseDocumentoDto = 'ine' | 'comprobante_domicilio' | 'contrato_arrendamiento' | 'adicional';

/** Campos del formulario; los archivos van en `archivo` (un PDF de hasta 10 MB) o en `fotos` (de 1 a 20, en orden de página), no en los dos. */
export class SubirDocumentoDto {
  /** Spec 050 (A4): `adicional`, opcional para cualquier titular, hasta 5 vigentes; nunca cuenta como faltante. */
  @IsIn([...CLASES_DOCUMENTO]) clase!: 'ine' | 'comprobante_domicilio' | 'contrato_arrendamiento' | 'adicional';
  /**
   * El id del documento que se reemplaza (en la ficha, supervisor y administrador). Sin él, si ya hay uno de esa clase es 409 `DOCUMENTO_YA_EXISTE`;
   * en `adicional` se agrega otro, y con 5 vigentes es 409 `ADICIONALES_COMPLETOS`.
   */
  @IsOptional() @IsUUID() reemplaza?: string;
  /** Obligatoria en `adicional` (400 `VALIDACION` en `descripcion`): qué es, p. ej. «Carta poder». Se guarda en una línea; se ignora en las demás clases. */
  @IsOptional() @IsString() @MaxLength(MAX_DESCRIPCION) descripcion?: string;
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
  clase!: 'ine' | 'comprobante_domicilio' | 'contrato_arrendamiento' | 'adicional';
  /** Solo en `adicional` (spec 050, A4): qué es; nula en las demás clases. */
  descripcion!: string | null;
  /** `pdf`: se subió un PDF; `fotos`: se armó con fotos. */
  origen!: 'pdf' | 'fotos';
  /** Cuántas fotos lleva; nulo en un PDF subido. */
  paginas!: number | null;
  bytes!: number;
  subidoEn!: string;
  /** Con `enSuCelular`, quien hizo el QR: no lo subió esa persona. */
  subidoPor!: PersonaDocumentoDto;
  /** Spec 051: lo subió la propia persona en su pre-registro. Se dice «en su celular», sin `subidoPor`. */
  enSuCelular!: boolean;
}

/** Lo que esta persona firmó. */
export class FirmaTitularDto {
  id!: string;
  /** Para abrirlo con `GET /documentos/:id/archivo` (supervisor y administrador). */
  documentoId!: string;
  clase!: 'aviso_privacidad' | 'reglamento';
  /** «Reglamento de residentes», «Aviso de privacidad»… */
  titulo!: string;
  /** El tipo que tenía al firmar. */
  tipoPersona!: 'residente' | 'proveedor' | 'escolar';
  version!: string;
  /** En papel, cuándo se subió: la hora de la firma no se conoce. */
  firmadoEn!: string;
  medio!: 'caja' | 'celular' | 'papel';
  /** Hojas del PDF o, en papel, cuántas fotos; nulo si en papel se subió un PDF. */
  paginas!: number | null;
  /** Quien atendió o, en papel, quien lo subió. */
  atendio!: PersonaDocumentoDto;
  /** Falso si después salió una versión que exige firmar otra vez. */
  alCorriente!: boolean;
}

export class ImpresionFirmaDto {
  /** Va en `impresionId` al subir lo firmado. */
  id!: string;
  version!: string;
  en!: string;
  por!: PersonaDocumentoDto;
  /** Falso si una versión posterior exige firmar otra vez o, en un alta en espera, si cambió el nombre o el domicilio: hay que imprimirla de nuevo. */
  vale!: boolean;
}

/** Lo que falta firmar: la versión vigente. */
export class FirmaPendienteDto {
  clase!: 'aviso_privacidad' | 'reglamento';
  titulo!: string;
  version!: string;
  /** De ejemplo: nunca sale en producción. */
  borrador!: boolean;
  /** Ya lo había firmado, pero esa firma no cuenta: `motivo` dice por qué. */
  volverAFirmar!: boolean;
  /**
   * `SIN_FIRMAR`; `VERSION_NUEVA`, si salió una que exige firmar otra vez; o `DATOS_CAMBIARON`, solo en un alta en espera (spec 050): lo firmado llevaba
   * otro nombre u otro domicilio.
   */
  motivo!: 'SIN_FIRMAR' | 'VERSION_NUEVA' | 'DATOS_CAMBIARON';
  /** Obsoleto (spec 045): siempre vacío, porque el nombre del fraccionamiento es el de la privada y nunca falta. Se conserva para la web anterior. */
  @ApiProperty({ deprecated: true, enum: ['fraccionamientoNombre'], isArray: true }) faltanDatos!: 'fraccionamientoNombre'[];
  /** Se imprimió para firmar en papel y falta subirlo; nulo si no se ha impreso. */
  impreso!: ImpresionFirmaDto | null;
}

/** El código vivo para firmar en el celular (G5). */
export class EnlaceFirmaDto {
  id!: string;
  venceEn!: string;
  /** Cuándo se abrió por primera vez en un celular; nulo si todavía no. */
  abiertoEn!: string | null;
  por!: PersonaDocumentoDto;
}

export class DocumentosTitularDto {
  /** Falso mientras el almacén no esté configurado: lo demás va vacío y no se muestra nada. */
  habilitado!: boolean;
  /** Las clases que se le pueden subir a este titular. */
  acepta!: ('ine' | 'comprobante_domicilio' | 'contrato_arrendamiento' | 'adicional')[];
  /** Las que debe tener, según su tipo y su tenencia. */
  requeridos!: ('ine' | 'comprobante_domicilio' | 'contrato_arrendamiento')[];
  /** Las que debe tener y no están: con alguna, o con algo en `firmasPendientes`, la ficha dice «Faltan documentos». */
  faltan!: ('ine' | 'comprobante_domicilio' | 'contrato_arrendamiento')[];
  /** Los vigentes que se subieron, a lo más uno por clase (y hasta 5 `adicional`). Lo firmado va en `firmas`. */
  documentos!: DocumentoDto[];
  /** De la más reciente a la más antigua; una versión nueva no quita la que ya firmó. */
  firmas!: FirmaTitularDto[];
  firmasPendientes!: FirmaPendienteDto[];
  /** Nulo si no hay o ya venció. Mientras la caja espera, basta consultar esta lista cada 3 a 5 segundos. */
  enlaceFirma!: EnlaceFirmaDto | null;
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
