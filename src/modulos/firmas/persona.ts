import type { EntityManager } from 'typeorm';
import { Calle, Privada, type Titular, Unidad } from '../../db/entidades';
import type { DestinoDocumento } from '../documentos/guardado';
import { nombreDeEdificio } from '../unidades/edificios';

/** De quién es una firma, una impresión o un código: un titular, o un alta en espera (spec 050) hasta que se liga al titular nuevo. */
export type Persona = DestinoDocumento;

/** Lo que se necesita de quien firma: qué se le pide (`tipo`) y qué sale impreso junto a su firma. */
export interface QuienFirma {
  /** Nula: un alta sin ancla que sirva, así que no hay nada firmado. */
  persona: Persona | null;
  privadaId: string;
  tipo: string;
  nombre: string | null;
  unidadId: string | null;
  baja: boolean;
}

export const quienEs = (t: Titular): QuienFirma => ({ persona: { titularId: t.id }, privadaId: t.privadaId, tipo: t.tipo, nombre: t.nombre, unidadId: t.unidadId, baja: t.estado === 'baja' });

export const idDe = (p: Persona | null): string | null => p?.titularId ?? p?.altaId ?? null;

/** Lo suyo en `firmas_titular`, `firmas_impresiones` y `enlaces_firma`; `n`: el parámetro con `idDe`. Lo ya ligado es del titular, no del alta. */
export const suyo = (p: Persona | null, n: number, alias = ''): string => (p?.titularId ? `${alias}titular_id = $${n}` : `(${alias}alta_id = $${n} AND ${alias}titular_id IS NULL)`);

/** Lo mismo, para buscar con las entidades y para la bitácora. */
export const duenoDe = (p: Persona): { titularId: string } | { altaId: string } => (p.titularId ? { titularId: p.titularId } : { altaId: p.altaId as string });

/** Lo que identifica a la persona en el bloque de firma. */
export interface Impreso {
  nombre: string;
  domicilio: string;
}

/** El nombre y el domicilio del bloque de firma: la única regla, para el PDF, para lo que enseña la caja y para saber si cambiaron. El domicilio va vacío si no tiene casa. */
export async function impresoDe(m: EntityManager, q: Pick<QuienFirma, 'privadaId' | 'nombre' | 'unidadId'>): Promise<Impreso> {
  const nombre = q.nombre ?? '';
  const unidad = q.unidadId ? await m.findOneBy(Unidad, { id: q.unidadId }) : null;
  if (!unidad) return { nombre, domicilio: '' };
  const calle = await m.findOneBy(Calle, { id: unidad.calleId });
  const privada = await m.findOneByOrFail(Privada, { id: q.privadaId });
  const edificio = await nombreDeEdificio(m, unidad);
  return { nombre, domicilio: [calle?.nombre, edificio && `edificio ${edificio}`, unidad.interior && `int. ${unidad.interior}`, privada.nombre].filter(Boolean).join(', ') };
}
