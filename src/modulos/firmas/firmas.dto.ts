import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsNumber, IsOptional, IsString, IsUUID, Matches, Min, ValidateNested } from 'class-validator';
import { CLASES_FIRMA, TIPOS_CAMPO, TIPOS_QUE_FIRMAN } from '../../core/firma-pdf';
import { VERSION_AVISO } from '../../core/aviso-privacidad';

/** Campos del formulario; el PDF va en `archivo` (hasta 4 MB y 30 hojas). */
export class SubirDocumentoFirmaDto {
  @IsIn([...CLASES_FIRMA]) clase!: 'aviso_privacidad' | 'reglamento';
  /** Obligatorio en un reglamento; el aviso no lo lleva. */
  @IsOptional() @IsIn([...TIPOS_QUE_FIRMAN]) tipoPersona?: 'residente' | 'proveedor' | 'escolar';
  /** Obligatorio en el aviso: la versión del texto (`AAAA-MM-DD`). Solo se publica si es la vigente. */
  @IsOptional() @Matches(VERSION_AVISO, { message: 'AAAA-MM-DD' }) versionAviso?: string;
}

/** Un recuadro, en fracciones (0 a 1) de la hoja como se ve, desde arriba a la izquierda. */
export class CampoFirmaDto {
  @IsIn([...TIPOS_CAMPO]) tipo!: 'firma' | 'nombre' | 'fecha' | 'domicilio' | 'atendio';
  /** Desde 1. */
  @IsInt() @Min(1) pagina!: number;
  @IsNumber() x!: number;
  @IsNumber() y!: number;
  @IsNumber() ancho!: number;
  @IsNumber() alto!: number;
}

export class GuardarCamposDto {
  @IsArray() @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => CampoFirmaDto) campos!: CampoFirmaDto[];
}

export class VistaPreviaFirmaDto {
  /** Para verlos sin guardarlos; sin ellos, los guardados. */
  @IsOptional() @IsArray() @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => CampoFirmaDto) campos?: CampoFirmaDto[];
}

export class PublicarDocumentoFirmaDto {
  /** ¿Quienes ya firmaron una versión anterior tienen que firmar otra vez? En la primera versión no importa. */
  @IsBoolean() exigeFirmarOtraVez!: boolean;
}

export class HojaDto {
  ancho!: number;
  alto!: number;
}

export class PersonaFirmaDto {
  id!: string;
  nombre!: string;
}

/** Una versión del aviso o de un reglamento, igual en todas las privadas. */
export class DocumentoFirmaDto {
  id!: string;
  clase!: 'aviso_privacidad' | 'reglamento';
  tipoPersona!: 'residente' | 'proveedor' | 'escolar' | null;
  versionAviso!: string | null;
  estado!: 'borrador' | 'vigente' | 'retirada';
  /** Consecutiva por documento; nula en un borrador. */
  version!: number | null;
  bytes!: number;
  paginas!: number;
  /** Cada hoja como se ve, en puntos. */
  hojas!: HojaDto[];
  campos!: CampoFirmaDto[];
  /** Los recuadros que faltan: con alguno no se publica. */
  sinMarcar!: ('firma' | 'nombre' | 'fecha' | 'domicilio' | 'atendio')[];
  exigeFirmarOtraVez!: boolean;
  subidoEn!: string;
  publicadaEn!: string | null;
  publicadaPor!: PersonaFirmaDto | null;
  /** Cuántas personas firmaron esta versión, en las privadas que ve quien consulta. */
  firmas!: number;
}

export class TrazoDto {
  /** Lo que mide el recuadro donde se firmó. */
  @IsNumber() ancho!: number;
  @IsNumber() alto!: number;
  /** Líneas de puntos `[x, y]`, desde arriba a la izquierda. Sin tiempos ni presión. Hasta 5,000 puntos. */
  @ApiProperty({ type: 'array', items: { type: 'array', items: { type: 'array', items: { type: 'number' } } } })
  @IsArray() lineas!: number[][][];
}

export class FirmarDto {
  /** La versión que leyó: debe seguir vigente. */
  @IsUUID() documentoFirmaId!: string;
  /** Cuántas hojas se mostraron: todas, si no 422 `LECTURA_INCOMPLETA`. */
  @IsInt() @Min(0) paginasMostradas!: number;
  @ValidateNested() @Type(() => TrazoDto) trazo!: TrazoDto;
}

export class ImprimirFirmaDto {
  @IsUUID() documentoFirmaId!: string;
}

/** Campos del formulario; los archivos van en `archivo` o en `fotos`, con los mismos límites que los demás documentos. */
export class FirmaEnPapelDto {
  /** La versión que se imprimió. */
  @IsUUID() documentoFirmaId!: string;
  /** El `documentoId` del firmado en papel que se corrige (supervisor y administrador). */
  @IsOptional() @IsString() @IsUUID() reemplaza?: string;
}
