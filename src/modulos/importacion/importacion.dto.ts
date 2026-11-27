import { IsIn, IsOptional } from 'class-validator';

export class ConsultaImportacionDto {
  /** Solo para CSV: a qué hoja de la plantilla corresponde (si no, se reconoce por sus encabezados). */
  @IsOptional() @IsIn(['Calles', 'Titulares', 'Vehiculos', 'Tags']) hoja?: string;
}

export class ConteosDto {
  nuevas!: number;
  actualizadas!: number;
  sinCambios!: number;
  conError!: number;
}

export class ErrorFilaDto {
  hoja!: string;
  fila!: number;
  columna!: string;
  motivo!: string;
}

export class NoNormalizadaDto {
  fila!: number;
  direccion!: string;
  motivo!: string;
}

export class TagImportadoDto {
  numero!: string;
  titular!: string;
  /** El pagado hasta que tendrá el TAG (AAAA-MM). */
  pagadoHasta!: string | null;
  /** El estado de cobranza que calcula Keyloop. */
  estadoKeyloop!: string;
  /** El ESTATUS capturado en el Excel, para compararlo (REQ-101). */
  estatusExcel!: string | null;
  diferencia!: boolean;
  estadoAdmin!: string;
  accion!: 'nueva' | 'actualizada' | 'sinCambios';
}

export class ResumenImportacionDto {
  id!: string;
  conteos!: ConteosDto;
  errores!: ErrorFilaDto[];
  unidadesNuevas!: string[];
  noNormalizadas!: NoNormalizadaDto[];
  tags!: TagImportadoDto[];
  titularesNuevos!: number;
  diferenciasEstatus!: { porTag: number; totales: { excel: Record<string, number>; keyloop: Record<string, number> } };
}

export class ConfirmadaDto {
  id!: string;
  estado!: string;
  conteos!: ConteosDto;
}

export class ImportacionFilaDto {
  id!: string;
  estado!: string;
  archivoNombre!: string;
  creadaEn!: string;
  creadaPor!: string;
  conteos!: ConteosDto;
}
