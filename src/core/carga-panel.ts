import type { TipoTitular } from './tipos';

/** Columnas de `CARGA PANEL VIGENTE`, en el orden de REQ-68 (las obligatorias llevan asterisco). */
export const ENCABEZADOS_CARGA = [
  '*Person ID',
  '*Organization',
  '*Person Name',
  '*Gender',
  'Contact',
  'Email',
  'Effective Time',
  'Expiry Time',
  'Card No.',
  'Room No.',
] as const;

export interface FilaCarga {
  '*Person ID': string;
  '*Organization': string;
  '*Person Name': string;
  '*Gender': 1;
  Contact: '';
  Email: '';
  'Effective Time': '';
  'Expiry Time': '';
  'Card No.': string;
  'Room No.': 1;
}

/** Un TAG que entra en la carga, con su titular y tipo; la lista llega ordenada por tipo, titular y número. */
export interface TagDeCarga {
  titularId: string;
  tipo: TipoTitular;
  numero: string;
}

/** Fila de `panel_personas`: identidad estable del bloque de un titular entre cargas. */
export interface PanelPersona {
  titularId: string;
  bloque: number;
  personId: number;
  numeroNombre: number;
}

export interface CategoriasCarga {
  /** Segunda parte de `Organization` por tipo. */
  organizacion: Record<TipoTitular, string>;
  /** Prefijo de `Person Name` por tipo. */
  nombre: Record<TipoTitular, string>;
}

/** Valores iniciales de la hoja [E]; personal especial es TODO: Verify con Aron (Q-40). */
export const CATEGORIAS_POR_OMISION: CategoriasCarga = {
  organizacion: {
    residente: 'Residente',
    proveedor: 'Proveedor',
    escolar: 'Escolar',
    visita_programada: 'Visitas Programadas',
    personal_especial: 'Personal Especial',
  },
  nombre: {
    residente: 'Residente',
    proveedor: 'Proveedor',
    escolar: 'Escuelas',
    visita_programada: 'VPIA',
    personal_especial: 'Personal Especial',
  },
};

export const TAGS_POR_FILA = 5;
const PRIMER_PERSON_ID = 1_000_001;
const MAX_PERSON_ID = 9_999_999;
const MAX_NUMERO_NOMBRE = 99_999;

export interface ResultadoCarga {
  filas: FilaCarga[];
  /** Personas que no existían: hay que guardarlas en `panel_personas` para reusarlas en la próxima carga. */
  personasNuevas: PanelPersona[];
}

/**
 * Arma las filas de la carga (REQ-69): hasta 5 TAGs por fila separados por `;`; más de 5 siguen en otra fila
 * con otro `Person ID`. `Person Name` es sintético y no lleva el nombre del titular.
 */
export function armarCarga(
  tags: readonly TagDeCarga[],
  organizacionCarga: string,
  personas: readonly PanelPersona[],
  categorias: CategoriasCarga = CATEGORIAS_POR_OMISION,
): ResultadoCarga {
  const existentes = new Map(personas.map((p) => [`${p.titularId}:${p.bloque}`, p]));
  let ultimoId = Math.max(PRIMER_PERSON_ID - 1, ...personas.map((p) => p.personId));
  let ultimoNombre = Math.max(0, ...personas.map((p) => p.numeroNombre));
  const personasNuevas: PanelPersona[] = [];

  const grupos: { titularId: string; tipo: TipoTitular; bloque: number; numeros: string[] }[] = [];
  const bloques = new Map<string, number>();
  for (const t of tags) {
    const ultimo = grupos[grupos.length - 1];
    if (ultimo && ultimo.titularId === t.titularId && ultimo.numeros.length < TAGS_POR_FILA) {
      ultimo.numeros.push(t.numero);
      continue;
    }
    const bloque = bloques.get(t.titularId) ?? 0;
    bloques.set(t.titularId, bloque + 1);
    grupos.push({ titularId: t.titularId, tipo: t.tipo, bloque, numeros: [t.numero] });
  }

  const filas = grupos.map((g): FilaCarga => {
    let persona = existentes.get(`${g.titularId}:${g.bloque}`);
    if (!persona) {
      if (ultimoId >= MAX_PERSON_ID || ultimoNombre >= MAX_NUMERO_NOMBRE) {
        throw new RangeError('Se agotó la numeración de Person ID o de Person Name de la privada.');
      }
      persona = { titularId: g.titularId, bloque: g.bloque, personId: ++ultimoId, numeroNombre: ++ultimoNombre };
      personasNuevas.push(persona);
    }
    return {
      '*Person ID': String(persona.personId).padStart(7, '0'),
      '*Organization': `${organizacionCarga}/${categorias.organizacion[g.tipo]}`,
      '*Person Name': `${categorias.nombre[g.tipo]} ${String(persona.numeroNombre).padStart(5, '0')}`,
      '*Gender': 1,
      Contact: '',
      Email: '',
      'Effective Time': '',
      'Expiry Time': '',
      'Card No.': g.numeros.join(';'),
      'Room No.': 1,
    };
  });

  return { filas, personasNuevas };
}

/** Altas y bajas de TAGs contra la carga anterior (REQ-70, REQ-71). */
export function diferenciasCarga(anterior: readonly string[], nueva: readonly string[]): { entran: string[]; salen: string[] } {
  const a = new Set(anterior);
  const n = new Set(nueva);
  return { entran: nueva.filter((x) => !a.has(x)), salen: anterior.filter((x) => !n.has(x)) };
}
