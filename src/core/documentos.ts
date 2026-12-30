/** Archivos que se le piden a un titular (spec 045). Lo que falta se calcula siempre; no se guarda. */

export const CLASES_DOCUMENTO = ['ine', 'comprobante_domicilio', 'contrato_arrendamiento', 'adicional'] as const;
export type ClaseDocumento = (typeof CLASES_DOCUMENTO)[number];
/** Las que se le pueden pedir a alguien; `adicional` nunca. */
export type ClaseRequerida = Exclude<ClaseDocumento, 'adicional'>;

/** Spec 050 (A4): cualquier titular puede tener hasta 5 archivos adicionales vigentes, cada uno con su descripción corta. */
export const MAX_ADICIONALES = 5;
export const MAX_DESCRIPCION = 40;

/** Lo que debe tener: solo residentes; el contrato, solo quien renta. Sin tenencia capturada no se le pide el contrato. */
export function archivosRequeridos(tipo: string, tenencia: string | null): ClaseRequerida[] {
  if (tipo !== 'residente') return [];
  return tenencia === 'inquilino' ? ['ine', 'comprobante_domicilio', 'contrato_arrendamiento'] : ['ine', 'comprobante_domicilio'];
}

/** Lo que se le recibe: nada que no pueda hacer falta, más los adicionales (a cualquiera). Sin tenencia capturada sí se le recibe el contrato. */
export function archivosAceptados(tipo: string, tenencia: string | null): ClaseDocumento[] {
  if (tipo !== 'residente') return ['adicional'];
  return tenencia === 'propietario' ? ['ine', 'comprobante_domicilio', 'adicional'] : [...CLASES_DOCUMENTO];
}

/** La descripción de un adicional en una línea, sin caracteres de control; nula si queda vacía. Quien llama revisa el largo (`MAX_DESCRIPCION`). */
export function descripcionLimpia(x: string | null | undefined): string | null {
  // eslint-disable-next-line no-control-regex -- se quitan justamente los de control
  const t = (x ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return t === '' ? null : t;
}

export const archivosFaltantes = (tipo: string, tenencia: string | null, tiene: readonly string[]): ClaseRequerida[] => archivosRequeridos(tipo, tenencia).filter((c) => !tiene.includes(c));

/** Spec 050 (D2): lo que se sube en un alta de la caja que nunca se confirma se purga a las 24 horas. */
export const HORAS_ALTA_CAJA = 24;
/** Spec 051: lo que vive un pre-registro desde que se crea. Tomarlo en la caja o pedir otro QR no lo alarga. */
export const HORAS_PRE_REGISTRO = 48;
/** Archivos que una persona sube en su pre-registro, contando los que reemplaza. */
export const MAX_ARCHIVOS_PRE_REGISTRO = 15;
/** Vehículos que se capturan en un pre-registro. */
export const MAX_VEHICULOS_PRE_REGISTRO = 10;

export type RechazoPdf = 'PDF_INVALIDO' | 'PDF_CON_CONTRASENA';

/**
 * Revisa un PDF por su contenido; nulo si está bien. No lo interpreta ni puede asegurar que no traiga scripts: por eso nunca se ejecuta en el
 * servidor y se entrega con `nosniff`. `/Encrypt` va siempre en claro (en el trailer o en el diccionario del xref), también en un PDF comprimido.
 */
export function revisarPdf(datos: Buffer): RechazoPdf | null {
  if (datos.subarray(0, 5).toString('latin1') !== '%PDF-' || !datos.subarray(-2048).includes('%%EOF')) return 'PDF_INVALIDO';
  for (let i = datos.indexOf('/Encrypt'); i >= 0; i = datos.indexOf('/Encrypt', i + 8)) {
    if (!/[A-Za-z]/.test(String.fromCharCode(datos[i + 8]))) return 'PDF_CON_CONTRASENA';
  }
  return null;
}

// --- borrado programado (G6) ---

/** Días que se conserva en el almacén lo eliminado, lo reemplazado y lo que nunca se completó. */
export const DIAS_BORRADO = 30;
/** Corre cada día: con dos corridas perdidas ya hay que avisar. */
const MAX_SIN_CORRER_MS = 48 * 3_600_000;

export interface ConteoBorrado {
  borrados: number;
  fallidos: number;
  /** Lo que sigue en el almacén después de `DIAS_BORRADO`. */
  vencidos: number;
}
export type ResultadoBorrado = 'apagado' | 'ocupado' | 'almacen_equivocado' | ConteoBorrado;

/** ¿La corrida necesita que alguien la revise? */
export const hayAlerta = (r: ResultadoBorrado): boolean => r === 'almacen_equivocado' || (typeof r === 'object' && r.fallidos + r.vencidos > 0);

/** ¿Dejó de correr? También si nunca ha corrido. */
export const borradoAtrasado = (ultima: Date | null, ahora: Date): boolean => ultima === null || ahora.getTime() - ultima.getTime() > MAX_SIN_CORRER_MS;
