import { type EntityManager, In } from 'typeorm';
import { ErrorApi } from '../../comun/error-api';
import { normalizarEdificio, normalizarTexto } from '../../core/unidad';
import { Colonia, Edificio, type Unidad } from '../../db/entidades';
import type { BitacoraService } from '../bitacora/bitacora.service';

/** El nombre del edificio de cada casa, por id de edificio (spec 058). Es la única fuente: `unidades.edificio` no se lee. */
export async function nombresDeEdificios(m: EntityManager, unidades: readonly Pick<Unidad, 'edificioId'>[]): Promise<Map<string, string>> {
  const ids = [...new Set(unidades.map((u) => u.edificioId).filter((x): x is string => !!x))];
  const filas = ids.length ? await m.find(Edificio, { where: { id: In(ids) }, select: { id: true, nombre: true } }) : [];
  return new Map(filas.map((e) => [e.id, e.nombre]));
}

export async function nombreDeEdificio(m: EntityManager, u: Pick<Unidad, 'edificioId'>): Promise<string | null> {
  return (u.edificioId && (await nombresDeEdificios(m, [u])).get(u.edificioId)) || null;
}

export interface EdificioNuevo {
  empresaId: string;
  privadaId: string;
  calleId: string;
  nombre: string;
  usuarioId: string;
  dentroFraccionamiento?: boolean | null;
}

/**
 * El edificio activo con ese nombre en la calle; si no existe lo crea. Con la calle ya bloqueada. ON CONFLICT: si otra transacción lo está creando la
 * espera y usa el suyo. 404 solo si lo dieron de baja en ese instante.
 */
export async function edificioPorNombre(m: EntityManager, bitacora: BitacoraService, e: EdificioNuevo): Promise<Edificio> {
  const nombreNorm = normalizarEdificio(e.nombre);
  const buscar = () => m.findOne(Edificio, { where: { privadaId: e.privadaId, calleId: e.calleId, nombreNorm, estado: 'activa' }, lock: { mode: 'pessimistic_read' } });
  const previo = await buscar();
  if (previo) return previo;
  const nombre = e.nombre.trim();
  const [creado]: { id: string }[] = await m.query(
    `INSERT INTO edificios (empresa_id, privada_id, calle_id, nombre, nombre_norm, dentro_fraccionamiento, creado_por) VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (privada_id, calle_id, nombre_norm) WHERE estado = 'activa' DO NOTHING RETURNING id`,
    [e.empresaId, e.privadaId, e.calleId, nombre, nombreNorm, e.dentroFraccionamiento ?? null, e.usuarioId],
  );
  if (creado) await bitacora.registrar({ entidad: 'edificio', entidadId: creado.id, privadaId: e.privadaId, accion: 'crear', despues: { nombre, calleId: e.calleId } });
  const edificio = await buscar();
  if (!edificio) throw new ErrorApi(404, 'NO_ENCONTRADO', 'No se encontró lo que buscas.');
  return edificio;
}

/** La colonia activa con ese nombre; si no existe la crea, con la misma regla que `edificioPorNombre`. */
export async function coloniaPorNombre(m: EntityManager, bitacora: BitacoraService, c: { empresaId: string; privadaId: string; nombre: string; usuarioId: string }): Promise<Colonia> {
  const nombre = c.nombre.trim();
  const nombreNorm = normalizarTexto(nombre);
  const buscar = () => m.findOne(Colonia, { where: { privadaId: c.privadaId, nombreNorm, estado: 'activa' }, lock: { mode: 'pessimistic_read' } });
  const previa = await buscar();
  if (previa) return previa;
  const [creada]: { id: string }[] = await m.query(
    `INSERT INTO colonias (empresa_id, privada_id, nombre, nombre_norm, creado_por) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (privada_id, nombre_norm) WHERE estado = 'activa' DO NOTHING RETURNING id`,
    [c.empresaId, c.privadaId, nombre, nombreNorm, c.usuarioId],
  );
  if (creada) await bitacora.registrar({ entidad: 'colonia', entidadId: creada.id, privadaId: c.privadaId, accion: 'crear', despues: { nombre } });
  const colonia = await buscar();
  if (!colonia) throw new ErrorApi(404, 'NO_ENCONTRADO', 'No se encontró lo que buscas.');
  return colonia;
}
