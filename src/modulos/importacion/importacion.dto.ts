import { ApiPropertyOptional } from '@nestjs/swagger';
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
  /** Spec 047: el TAG cambia de persona en este archivo, o cambió en una importación anterior: lo guardado sigue con quien lo tenía. Ausente si no hubo. */
  tagMovido?: number;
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
  /**
   * `tag`: la clave del archivo no existe en el sistema y quien tiene uno de sus TAGs parece la misma persona. `nombre` (spec 047): sus TAGs son de otra
   * persona y se encontró su propia ficha por su nombre y además su teléfono o su casa.
   */
  reconocidoPor!: 'clave' | 'tag' | 'nombre';
  /** El TAG por el que se le reconoció; nulo si fue por su clave o su nombre. */
  tag!: string | null;
  /** Se le reconoció por su clave, pero la fila trae este TAG, que es de alguien más y pasa a ella (spec 047; está en `tagsQueCambianDePersona`). */
  tagAjeno!: string | null;
  /**
   * Su clave es conocida, pero el nombre es otro (sin contar mayúsculas, acentos ni espacios) y trae un `tagAjeno`. Lleva también su advertencia en la
   * columna `nombre`. Desde la 047, a quien se reconoce por el TAG es la misma persona: si su nombre cambia lleva la advertencia, pero aquí va `false`.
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

/** Spec 047: un TAG del archivo que pasa de una persona a otra. La de antes conserva todo lo demás. */
export class TagQueCambiaDePersonaDto {
  /** De la hoja Tags. */
  fila!: number;
  numero!: string;
  /** Nombre de quien lo tiene hoy. */
  loTiene!: string;
  /** Cuántos TAGs sin cancelar le quedan a esa persona con todo el archivo aplicado; 0: se queda sin TAG. */
  leQuedan!: number;
  /** Nombre de quien lo recibe, como quedará. */
  pasaA!: string;
  /** `nueva`: se le hace su ficha; `existente`: ya tiene y va a la suya; `aparte`: se le hace, pero podría ser la misma persona que `parecidaA`. */
  ficha!: 'nueva' | 'existente' | 'aparte';
  /** Solo con `aparte`: el nombre de la ficha a la que se parece. Casi siempre es `loTiene`; si no, es otra con ese mismo nombre. */
  parecidaA!: string | null;
  /** AAAA-MM; nulo sin pagos. Esos meses no pasan. */
  pagadoAntes!: string | null;
  /** Lo que dice el archivo (AAAA-MM); nulo sin pagos. */
  pagadoDespues!: string | null;
}

export class TagsQueCambianDePersonaDto {
  total!: number;
  /** Personas (no TAGs) que se quedan sin ninguno. */
  personasSinTag!: number;
  /** Números distintos en la hoja Tags. */
  tagsDelArchivo!: number;
  /** Más de 10, o más del 2 % de `tagsDelArchivo`: conviene revisar que sea el archivo correcto. */
  resaltar!: boolean;
  /** Hasta 500: primero quien se queda sin TAG, luego `aparte` y luego el resto, por fila. */
  lista!: TagQueCambiaDePersonaDto[];
}

/** Spec 047: una fila de la hoja Tags que no entra por cómo está su TAG hoy. La persona de la fila sí se importa. */
export class TagQueNoSeMueveDto {
  fila!: number;
  numero!: string;
  /** Nombre de quien lo tiene hoy; nulo si nadie. */
  loTiene!: string | null;
  /** Si nadie lo tiene, quién lo tuvo al final; nulo si nunca tuvo dueño. */
  loTuvo!: string | null;
  /** El nombre de la persona a la que el archivo se lo da. */
  enElArchivo!: string;
  /** `REPUESTO` y `VENTA_ANULADA` también salen si el archivo quiere reactivárselo a la misma persona. */
  motivo!: 'BLOQUEADO' | 'REPUESTO' | 'VENTA_ANULADA' | 'SOLICITUD_PENDIENTE' | 'PAGO_EN_LINEA';
  /** Solo con `BLOQUEADO`. */
  bloqueo!: 'perdido' | 'robado' | 'danado' | null;
  /** Solo con `REPUESTO`: el número que lo reemplazó. */
  repuestoPor!: string | null;
}

export class TagsQueNoSeMuevenDto {
  total!: number;
  /** Hasta 500, por fila. Si la fila tiene además otro error, no sale aquí: va completa en `errores`. */
  lista!: TagQueNoSeMueveDto[];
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
  /** Spec 046. Ausente al consultar una importación anterior. */
  titularesQueCambian?: TitularesQueCambianDto;
  /** Spec 047. Van también en `tags`, como `actualizada`, y no se repiten en `advertencias`. Ausente al consultar una importación anterior. */
  tagsQueCambianDePersona?: TagsQueCambianDePersonaDto;
  /** Spec 047. Cuentan en `conError` y no se repiten en `errores`. Ausente al consultar una importación anterior. */
  tagsQueNoSeMueven?: TagsQueNoSeMuevenDto;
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
   * Spec 041: TAGs del archivo que cambiaron después de la vista previa y no se escribieron: se bloquearon, se cancelaron, la caja los entregó, su
   * dueño los devolvió, o iban a cambiar de persona y ya tienen un trámite o cambió lo pagado (spec 047). Los que ya estaban devueltos en la vista previa no salen: ella ya lo avisó. Vacío si no hubo.
   */
  omitidos!: TagOmitidoDto[];
  /** Spec 047: los que sí pasaron de una persona a otra. */
  tagsQueCambiaronDePersona!: number;
}

export class ImportacionFilaDto {
  id!: string;
  estado!: string;
  archivoNombre!: string;
  creadaEn!: string;
  creadaPor!: string;
  conteos!: ConteosDto;
}
