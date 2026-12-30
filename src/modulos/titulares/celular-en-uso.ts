import { type EntityManager, In, Not } from 'typeorm';
import { Titular } from '../../db/entidades';

/**
 * SCRUM-84: el alcance de «un celular real, un titular activo» vive solo aquí: hoy, por privada. Devuelve quienes lo tienen, por nombre.
 * La usan la caja (`exigirCelularLibre`, que rechaza) y la importación (que avisa y nunca se detiene).
 */
export function titularesConCelular(m: EntityManager, privadaId: string, celulares: readonly string[], excepto?: string): Promise<Titular[]> {
  return m.find(Titular, {
    where: { privadaId, estado: 'activo', celular: In([...celulares]), ...(excepto ? { id: Not(excepto) } : {}) },
    order: { nombre: 'ASC', id: 'ASC' },
  });
}
