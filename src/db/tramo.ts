import type { DataSource } from 'typeorm';
import type { SesionActual } from '../comun/sesion';
import { conContexto } from './contexto';
import type { ContextoSolicitud } from './contexto-solicitud';

/** Una transacción corta. Las rutas `@SinTransaccion()` que esperan al cliente o al almacén trabajan con varias seguidas. */
export type Tramo = <T>(fn: () => Promise<T>) => Promise<T>;

/** Tramos con el contexto de RLS de la sesión del panel. */
export const tramosDe = (ds: DataSource, contexto: ContextoSolicitud, s: SesionActual): Tramo => (fn) =>
  conContexto(ds, { empresaId: s.empresaId, privadas: s.privadas, privadaId: s.privadaActivaId, rol: s.rol }, (m) => contexto.ejecutar(m, s, fn));
