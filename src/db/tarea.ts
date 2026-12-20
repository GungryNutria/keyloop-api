import { Inject, Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { conContexto, type ContextoSistema } from './contexto';
import { ContextoSolicitud } from './contexto-solicitud';

/** Una privada con recordatorios encendidos, con lo justo para decidir si le toca (spec 021, `recordatorios_privadas()`). */
export interface PrivadaTarea {
  empresaId: string;
  privadaId: string;
  zonaHoraria: string;
  recordatoriosHora: number;
}

/** Llave del candado consultivo de sesión: una sola corrida de recordatorios a la vez en todo el servidor. */
export const LLAVE_CANDADO_RECORDATORIOS = 'keyloop:recordatorios';

/**
 * Acceso a la base de la tarea programada de recordatorios (spec 021, T-3; H2 y H3 del T-0). No hay petición ni sesión: cada tramo abre su
 * propia transacción con el contexto de RLS de una privada.
 * - `leer`: rol `tarea` que pasa en seguida a `sistema` (READ ONLY), con el `ContextoSolicitud` puesto para reusar los servicios del cobro.
 * - `escribir`: rol `tarea`, lectura y escritura, solo esa privada.
 * - `candado`: `pg_try_advisory_lock` de sesión en una conexión dedicada que se queda abierta toda la corrida.
 */
@Injectable()
export class TareaDb {
  constructor(
    @Inject(DataSource) private readonly ds: DataSource,
    private readonly contexto: ContextoSolicitud,
  ) {}

  async privadas(): Promise<PrivadaTarea[]> {
    const filas: { empresa_id: string; privada_id: string; zona_horaria: string; recordatorios_hora: number }[] = await this.ds.query('SELECT * FROM recordatorios_privadas()');
    return filas.map((f) => ({ empresaId: f.empresa_id, privadaId: f.privada_id, zonaHoraria: f.zona_horaria, recordatoriosHora: f.recordatorios_hora }));
  }

  leer<T>(ctx: ContextoSistema, fn: (m: EntityManager) => Promise<T>): Promise<T> {
    return conContexto(this.ds, { empresaId: ctx.empresaId, privadas: [ctx.privadaId], privadaId: ctx.privadaId, rol: 'tarea' }, (m) =>
      this.contexto.ejecutarSistema(m, ctx, () => fn(m)),
    );
  }

  escribir<T>(ctx: ContextoSistema, fn: (m: EntityManager) => Promise<T>): Promise<T> {
    return conContexto(this.ds, { empresaId: ctx.empresaId, privadas: [ctx.privadaId], privadaId: ctx.privadaId, rol: 'tarea' }, fn);
  }

  /** El candado de la corrida, o nulo si otra la tiene. `soltar` lo libera y devuelve la conexión al pool. */
  candado(): Promise<{ soltar: () => Promise<void> } | null> {
    return candadoDeSesion(this.ds, LLAVE_CANDADO_RECORDATORIOS);
  }
}

/**
 * Una sola corrida a la vez en todo el servidor (tareas programadas: recordatorios, spec 021; barrido de pagos, spec 020 F2):
 * `pg_try_advisory_lock` de sesión en una conexión dedicada que se queda abierta (sin transacción) toda la corrida. Nulo si otra lo tiene.
 */
export async function candadoDeSesion(ds: DataSource, llave: string): Promise<{ soltar: () => Promise<void> } | null> {
  const qr = ds.createQueryRunner();
  await qr.connect();
  try {
    const [{ ok }]: { ok: boolean }[] = await qr.query('SELECT pg_try_advisory_lock(hashtext($1)) AS ok', [llave]);
    if (!ok) {
      await qr.release();
      return null;
    }
  } catch (e) {
    await qr.release();
    throw e;
  }
  return {
    soltar: async () => {
      try {
        await qr.query('SELECT pg_advisory_unlock(hashtext($1))', [llave]);
      } finally {
        await qr.release();
      }
    },
  };
}
