import { ApiExtraModels, ApiPropertyOptional, getSchemaPath } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';

export class ConsultaImportacionDto {
  /** Solo para CSV: a qué hoja de la plantilla corresponde (si no, se reconoce por sus encabezados). */
  @IsOptional() @IsIn(['Calles', 'Domicilios', 'Titulares', 'Vehiculos', 'Tags', 'Historial']) hoja?: string;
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
 * suma en `conteos`, que sigue contando filas de Calles, Domicilios, Titulares, Vehiculos y Tags. Reimportar reemplaza por TAG del archivo ×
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
  /** De quién es la fila. Solo en la respuesta de la vista previa (`POST /importaciones`); `GET /importaciones/:id` no lo trae. */
  nombre?: string;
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
  /** Un TAG que ya se devolvió sale `sinCambios`, con su advertencia. `conservado`: el TAG tiene cobros en Keyloop y no cambia su pagado hasta ni su estado (REQ-128). */
  accion!: 'nueva' | 'actualizada' | 'sinCambios' | 'conservado';
}

export class DatosTitularDto {
  nombre!: string;
  /** Nulo si no tiene o si es el provisional. */
  celular!: string | null;
  razonSocial!: string | null;
  claveExterna!: string | null;
  /** La dirección: «Calle Uno 15» o «Calle Uno, Torre B 204». */
  casa!: string | null;
  correo!: string | null;
  tenencia!: string | null;
}

/** Una persona que ya existe y a la que la importación le cambiaría los datos (spec 046). */
export class TitularQueCambiaDto {
  titularId!: string;
  /** De la hoja Titulares. */
  fila!: number;
  /** `tag`: la clave del archivo no existe en el sistema y se le reconoció por uno de sus TAGs. */
  reconocidoPor!: 'clave' | 'tag';
  /** El TAG por el que se le reconoció; nulo si fue por su clave. */
  tag!: string | null;
  /** Se le reconoció por su clave, pero la fila trae este TAG, que es de alguien más (y sale como error en la hoja Tags). */
  tagAjeno!: string | null;
  /**
   * El nombre es otro (sin contar mayúsculas, acentos ni espacios) y sus TAGs no respaldan la clave: se le reconoció por el TAG, o trae un `tagAjeno`.
   * Lleva también su advertencia en la columna `nombre`.
   */
  otraPersona!: boolean;
  /** Está dada de baja; importar no la reactiva. */
  enBaja!: boolean;
  /** Los que cambian de `antes` a `despues`. */
  campos!: ('nombre' | 'celular' | 'razonSocial' | 'claveExterna' | 'casa' | 'correo' | 'tenencia')[];
  /** Los demás que también cambiarían, sin sus valores. */
  otrosDatos!: ('conFactura' | 'escuela' | 'puesto' | 'alumno' | 'nivel' | 'dependenciaMotivo' | 'comentarios')[];
  /**
   * Lo que ya tiene y se queda con ella: importar no lo toca. Si `otraPersona`, la advertencia también lo dice. Ausente en las vistas previas guardadas
   * antes de que existiera: ahí no se sabe.
   */
  @ApiPropertyOptional({ enum: ['datosFacturacion', 'documentos', 'firmas'], isArray: true }) conserva?: ('datosFacturacion' | 'documentos' | 'firmas')[];
  antes!: DatosTitularDto;
  despues!: DatosTitularDto;
}

export class TitularesQueCambianDto {
  total!: number;
  /** Cuántas filas parecen hablar de otra persona. */
  otraPersona!: number;
  lista!: TitularQueCambiaDto[];
}

/** Los conteos de una hoja del archivo. */
export class ConteosHojaDto {
  nuevas!: number;
  actualizadas!: number;
  sinCambios!: number;
  conError!: number;
}

/** Lo que crea o cambia la hoja Domicilios en cada nivel (spec 058, E2). */
export class DomiciliosResumenDto {
  coloniasNuevas!: number;
  callesNuevas!: number;
  /** Ya existían y toman colonia o clave corta. */
  callesActualizadas!: number;
  edificiosNuevos!: number;
  /** Ya existían y cambia «dentro del fraccionamiento». */
  edificiosActualizados!: number;
  domiciliosNuevos!: number;
}

@ApiExtraModels(ConteosHojaDto)
export class ResumenImportacionDto {
  id!: string;
  conteos!: ConteosDto;
  /** Los conteos por hoja del archivo (`Calles`, `Domicilios`, `Titulares`...); solo las que traen filas. */
  @ApiPropertyOptional({ type: 'object', additionalProperties: { $ref: getSchemaPath(ConteosHojaDto) } }) porHoja?: Record<string, ConteosHojaDto>;
  errores!: ErrorFilaDto[];
  advertencias!: AdvertenciaFilaDto[];
  unidadesNuevas!: string[];
  noNormalizadas!: NoNormalizadaDto[];
  /**
   * Filas de Titulares que no entran por su domicilio (spec 058, E2); con más de 0 se descargan en `GET /importaciones/:id/no-coinciden.xlsx`.
   * Ausente en las importaciones anteriores: no tienen lista.
   */
  noCoinciden?: number;
  /** Solo si el archivo trae la hoja Domicilios. */
  domicilios?: DomiciliosResumenDto;
  tags!: TagImportadoDto[];
  titularesNuevos!: number;
  /** Spec 046. Ausente al consultar una importación anterior. */
  titularesQueCambian?: TitularesQueCambianDto;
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
  /** Los `omitidos` cuentan en `sinCambios`; en `conservados`, solo los TAGs que no cambiaron porque tienen cobros. */
  conteos!: ConteosDto;
  /**
   * Spec 041: TAGs del archivo que cambiaron después de la vista previa y no se escribieron: se bloquearon, se cancelaron, la caja los entregó o su
   * dueño los devolvió. Los que ya estaban devueltos en la vista previa no salen: ella ya lo avisó. Vacío si no hubo.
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
