import { normalizarTexto } from './unidad';

/** Los datos de una persona que una importación puede cambiar y conviene ver antes (spec 046). El celular va sin el provisional. */
export interface DatosTitular {
  nombre: string;
  celular: string | null;
  razonSocial: string | null;
  claveExterna: string | null;
}
export type CampoTitular = keyof DatosTitular;
const CAMPOS: readonly CampoTitular[] = ['nombre', 'celular', 'razonSocial', 'claveExterna'];

export const camposQueCambian = (antes: DatosTitular, despues: DatosTitular): CampoTitular[] => CAMPOS.filter((c) => antes[c] !== despues[c]);

/**
 * ¿El archivo parece hablar de otra persona? Solo si se le reconoció por el TAG (la clave no existe en el sistema) y el nombre es otro; mayúsculas,
 * acentos y espacios no cuentan. Con su clave, el archivo ya dice quién es y un nombre distinto es una corrección.
 */
export const pareceOtraPersona = (porTag: boolean, nombreActual: string, nombreNuevo: string): boolean => porTag && normalizarTexto(nombreActual) !== normalizarTexto(nombreNuevo);

export const avisoOtraPersona = (tag: string, nombreActual: string, nombreNuevo: string): string => `El TAG ${tag} es de ${nombreActual}. Al importar, esa persona pasará a llamarse ${nombreNuevo}.`;
