import { Injectable } from '@nestjs/common';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { EntityManager } from 'typeorm';
import type { SesionActual, SesionResidente } from '../comun/sesion';

interface Almacen {
  manager: EntityManager;
  /** Petición del panel (cookie). */
  sesion?: SesionActual;
  /** Petición de la app de residentes (Bearer). Nunca vienen las dos. */
  residente?: SesionResidente;
}

const almacen = new AsyncLocalStorage<Almacen>();

/**
 * Único camino de los servicios a la base: el `EntityManager` de la transacción de la petición, que ya trae el
 * contexto de RLS (ADR 0002). Los servicios no inyectan repositorios ni el DataSource.
 */
@Injectable()
export class ContextoSolicitud {
  ejecutar<T>(manager: EntityManager, sesion: SesionActual, fn: () => Promise<T>): Promise<T> {
    return almacen.run({ manager, sesion }, fn);
  }

  ejecutarResidente<T>(manager: EntityManager, residente: SesionResidente, fn: () => Promise<T>): Promise<T> {
    return almacen.run({ manager, residente }, fn);
  }

  manager(): EntityManager {
    const a = almacen.getStore();
    if (!a) throw new Error('No hay contexto de base de datos: la ruta no es autenticada.');
    return a.manager;
  }

  sesion(): SesionActual {
    const a = almacen.getStore();
    if (!a?.sesion) throw new Error('No hay sesión del panel en el contexto.');
    return a.sesion;
  }

  sesionResidente(): SesionResidente {
    const a = almacen.getStore();
    if (!a?.residente) throw new Error('No hay sesión de residente en el contexto.');
    return a.residente;
  }
}
