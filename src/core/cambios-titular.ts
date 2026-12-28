import { mesCorto } from './adeudo-vencido';
import type { Mes } from './meses';
import { normalizarTexto } from './unidad';

/**
 * Lo que una importación escribe en una persona que ya existe (spec 046). Es la única lista: de aquí salen la comparación de la vista previa y las
 * columnas que guarda la confirmación, así que nada cambia sin avisar. Un campo nuevo se agrega aquí y en ningún otro lado.
 * - `guarda`: `siempre` toma el valor que trae el plan; `siViene` conserva el del sistema si el archivo no lo trae; `celular`, además, nunca deja vacío a
 *   quien lo exige; `clave` se escribe aparte, antes que lo demás.
 * - `detalle`: en la vista previa se ve el antes y el después; de los otros solo se dice cuáles cambian.
 */
export const CAMPOS_IMPORTADOS = [
  { campo: 'nombre', columna: 'nombre', guarda: 'siempre', detalle: true },
  { campo: 'celular', columna: 'celular', guarda: 'celular', detalle: true },
  { campo: 'razonSocial', columna: 'razon_social', guarda: 'siViene', detalle: true },
  { campo: 'claveExterna', columna: 'clave_externa', guarda: 'clave', detalle: true },
  { campo: 'casa', columna: 'unidad_id', guarda: 'siViene', detalle: true },
  { campo: 'correo', columna: 'correo', guarda: 'siViene', detalle: true },
  { campo: 'tenencia', columna: 'tenencia', guarda: 'siViene', detalle: true },
  { campo: 'conFactura', columna: 'con_factura', guarda: 'siempre', detalle: false },
  { campo: 'escuela', columna: 'escuela', guarda: 'siViene', detalle: false },
  { campo: 'puesto', columna: 'puesto', guarda: 'siViene', detalle: false },
  { campo: 'alumno', columna: 'alumno', guarda: 'siViene', detalle: false },
  { campo: 'nivel', columna: 'nivel', guarda: 'siViene', detalle: false },
  { campo: 'dependenciaMotivo', columna: 'dependencia_motivo', guarda: 'siViene', detalle: false },
  { campo: 'comentarios', columna: 'comentarios', guarda: 'siViene', detalle: false },
] as const;

type Definicion = (typeof CAMPOS_IMPORTADOS)[number];
export type CampoImportado = Definicion['campo'];
export type CampoConDetalle = Extract<Definicion, { detalle: true }>['campo'];
export type OtroDato = Extract<Definicion, { detalle: false }>['campo'];
/** `casa` va por su clave (`UNO-B-204`) y `celular` sin el provisional. Nulo: el archivo no lo trae o la persona no lo tiene. */
export type ValoresTitular = Record<CampoImportado, string | boolean | null>;

/** Lo que tendrá: lo del archivo y, si no lo trae, lo que ya tenía. */
export function valoresFinales(archivo: ValoresTitular, previo: ValoresTitular): ValoresTitular {
  return Object.fromEntries(CAMPOS_IMPORTADOS.map(({ campo }) => [campo, archivo[campo] ?? previo[campo]])) as ValoresTitular;
}

export function camposQueCambian(antes: ValoresTitular, despues: ValoresTitular): { campos: CampoConDetalle[]; otrosDatos: OtroDato[] } {
  const cambian = CAMPOS_IMPORTADOS.filter(({ campo }) => antes[campo] !== despues[campo]);
  return { campos: cambian.filter((c) => c.detalle).map((c) => c.campo as CampoConDetalle), otrosDatos: cambian.filter((c) => !c.detalle).map((c) => c.campo as OtroDato) };
}

/** «Calle Uno 15» o «Calle Uno, Torre B 204». */
export const domicilio = (calle: string, edificio: string | null, interior: string): string => `${calle}${edificio ? `, ${edificio}` : ''} ${interior}`;

/** Mayúsculas, acentos y espacios no hacen a otra persona. */
export const esOtroNombre = (actual: string, nuevo: string): boolean => normalizarTexto(actual) !== normalizarTexto(nuevo);

/** Lo que sigue siendo de la persona aunque la importación le cambie el nombre: no lo escribe, pero hay que saberlo. */
const CONSERVA = { datosFacturacion: 'los datos de facturación', documentos: 'los documentos', firmas: 'las firmas' } as const;
export type DatoConservado = keyof typeof CONSERVA;

/** « y conserva los datos de facturación, los documentos y las firmas de Ana Prueba», según lo que tenga. */
function loQueConserva(datos: readonly DatoConservado[], de: string): string {
  if (datos.length === 0) return '';
  const nombres = datos.map((d) => CONSERVA[d]);
  return ` y conserva ${nombres.length > 1 ? `${nombres.slice(0, -1).join(', ')} y ${nombres.at(-1)}` : nombres[0]} de ${de}`;
}

export interface PosibleOtraPersona {
  /** Con quién se empareja la fila, y si está dada de baja. */
  actual: string;
  enBaja: boolean;
  nuevo: string;
  /** Solo si la fila lo cambia de casa. */
  casaNueva: string | null;
  clave: string;
  /** El TAG por el que se le reconoció, si su clave no existe en el sistema. */
  tag: string | null;
  /** Un TAG de la fila que es de alguien más, si se le reconoció por su clave. */
  tagAjeno: { numero: string; dueno: string } | null;
  conserva: readonly DatoConservado[];
}

/**
 * La advertencia de una fila que le cambia el nombre a alguien sin que sus TAGs respalden la clave, o nulo: se le reconoció por el TAG (spec 047: solo si
 * parece la misma persona, `esMismoTitular`), o su clave es de una persona y su TAG de otra. Con su clave y sus TAGs, un nombre distinto es una corrección.
 */
export function avisoOtraPersona(x: PosibleOtraPersona): string | null {
  if (!esOtroNombre(x.actual, x.nuevo) || (!x.tag && !x.tagAjeno)) return null;
  const cambio = `pasará a llamarse ${x.nuevo}${x.casaNueva ? ` y a vivir en ${x.casaNueva}${x.conserva.length > 0 ? ',' : ''}` : ''}${loQueConserva(x.conserva, x.actual)}.`;
  if (x.tag) return `El TAG ${x.tag} es de ${x.actual}${x.enBaja ? ', que está dada de baja' : ''}. Al importar, esa persona ${cambio}`;
  const ajeno = x.tagAjeno as { numero: string; dueno: string };
  return `La clave ${x.clave} es de ${x.actual}${x.enBaja ? ', que está dada de baja,' : ''} y el TAG ${ajeno.numero} es de ${ajeno.dueno}. Al importar, ${x.actual} ${cambio}`;
}

/** Spec 047: el TAG cambia de persona y nada más. Los meses pagados se quedan con quien los pagó. */
export function avisoMovimiento(x: { numero: string; de: string; a: string; pagadoHasta: Mes | null }): string {
  return `El TAG ${x.numero} pasa de ${x.de} a ${x.a}.${x.pagadoHasta ? ` ${x.de} lo tenía pagado hasta ${mesCorto(x.pagadoHasta)}: esos meses no pasan, cuenta lo del archivo.` : ''}`;
}
