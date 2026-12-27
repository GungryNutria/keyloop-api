import { IsIn, IsOptional } from 'class-validator';

export class ConsultaImportacionDto {
  /** Solo para CSV: a qué hoja de la plantilla corresponde (si no, se reconoce por sus encabezados). */
  @IsOptional() @IsIn(['Calles', 'Titulares', 'Vehiculos', 'Tags', 'Historial']) hoja?: string;
}

export class ConteosDto {
  nuevas!: number;
  actualizadas!: number;
  sinCambios!: number;
  conError!: number;
  /** Filas válidas con al menos una advertencia (REQ-127). */
  conAdvertencia!: number;
  /** TAGs con cobros en Keyloop que conservan su pagado hasta y su estado (REQ-128); también cuentan en `sinCambios`. */
  conservados!: number;
}

/** Celdas de la hoja Historial que no entran, por motivo (spec 015, AC-9). */
export class OmitidasHistorialDto {
  /** Mes de arranque en adelante: lo cubren los tickets (no es un error). */
  traslape!: number;
  /** El TAG no existe en la privada ni lo trae la hoja Tags. */
  tagInexistente!: number;
  /** `meses_pagados` no es un entero de 0 a 120 (texto, decimal, negativo o mayor); lo guardado en esa celda se conserva. Un 0 es "sin pago" y es válido. */
  valorInvalido!: number;
  /** El mes es anterior a marzo 2022. */
  anteriorA2022!: number;
  /** El mismo TAG y mes ya venía en una fila anterior: gana la primera, nunca se suman. */
  tagRepetido!: number;
  /** El TAG no tiene 8 dígitos. */
  tagInvalido!: number;
  /** El mes no es AAAA-MM. */
  mesInvalido!: number;
}

export class RangoMesesDto {
  /** AAAA-MM */
  desde!: string;
  hasta!: string;
}

export class ArranqueDto {
  /** Periodo (AAAA-MM) del primer ticket vigente de servicio de la privada. */
  mes!: string;
  /** Tickets vigentes de servicio en ese periodo. */
  tickets!: number;
}

/**
 * Agregados de la hoja Historial (spec 015, D-8). La unidad es la celda (un TAG en un mes); nunca trae filas por celda y no se
 * suma en `conteos`, que sigue contando filas de Calles, Titulares, Vehiculos y Tags. Reimportar reemplaza por TAG del archivo ×
 * rango de meses: lo guardado que el archivo ya no trae pasa a 0 (`aCero`).
 */
export class HistorialResumenDto {
  /** Meses de las celdas válidas del archivo; null si no hay ninguna. */
  rango!: RangoMesesDto | null;
  /** Mes de arranque de InnovAccess en la privada; null si aún no hay tickets de servicio (todo el archivo se guarda). */
  arranque!: ArranqueDto | null;
  /** Último mes que se guarda: el anterior al arranque o el último del archivo; null si no se guarda ningún mes. */
  hastaGuardado!: string | null;
  /** Día de inicio del periodo y zona horaria con que se calculó el arranque. */
  diaInicio!: number;
  zonaHoraria!: string;
  nuevas!: number;
  actualizadas!: number;
  aCero!: number;
  sinCambios!: number;
  omitidas!: OmitidasHistorialDto;
  /** Números de TAG inexistentes (hasta 100, en orden de aparición); es la fuente para la UI. */
  tagsInexistentes!: string[];
  /** Cuántos TAG distintos no existen (puede pasar de 100). */
  tagsInexistentesTotal!: number;
}

export class ErrorFilaDto {
  hoja!: string;
  fila!: number;
  columna!: string;
  motivo!: string;
}

/** Un dato mal escrito que se importa vacío, o una fila que se omite; no bloquea la importación (REQ-127). */
export class AdvertenciaFilaDto {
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
  /** `conservado`: el TAG tiene cobros en Keyloop y no cambia su pagado hasta ni su estado (REQ-128). */
  accion!: 'nueva' | 'actualizada' | 'sinCambios' | 'conservado';
}

export class ResumenImportacionDto {
  id!: string;
  conteos!: ConteosDto;
  errores!: ErrorFilaDto[];
  advertencias!: AdvertenciaFilaDto[];
  unidadesNuevas!: string[];
  noNormalizadas!: NoNormalizadaDto[];
  tags!: TagImportadoDto[];
  titularesNuevos!: number;
  /**
   * `totales.keyloop` cuenta cada TAG en la columna de su ESTATUS del Excel cuando coincide con él (un Moroso de Keyloop
   * marcado MOROSO en el Excel cuenta en MOROSO; spec 017) y, si no, en su `estadoCobranza`.
   */
  diferenciasEstatus!: { porTag: number; totales: { excel: Record<string, number>; keyloop: Record<string, number> } };
  /** Solo si el archivo trae la hoja Historial (spec 015). */
  historial?: HistorialResumenDto;
}

export class TagOmitidoDto {
  numero!: string;
  motivo!: string;
}

export class ConfirmadaDto {
  id!: string;
  estado!: string;
  /** Los `omitidos` cuentan en `conservados` y en `sinCambios`. */
  conteos!: ConteosDto;
  /**
   * Spec 041: TAGs del archivo que cambiaron después de la vista previa y no se escribieron: se bloquearon, la caja los entregó o su dueño los
   * devolvió. Vacío si no hubo.
   */
  omitidos!: TagOmitidoDto[];
}

export class ImportacionFilaDto {
  id!: string;
  estado!: string;
  archivoNombre!: string;
  creadaEn!: string;
  creadaPor!: string;
  conteos!: ConteosDto;
}
