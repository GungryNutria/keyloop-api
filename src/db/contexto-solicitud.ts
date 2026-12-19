import { Injectable } from '@nestjs/common';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { EntityManager } from 'typeorm';
import type { SesionActual, SesionResidente } from '../comun/sesion';
import { conContextoSistema, type ContextoSistema } from './contexto';

interface Almacen {
  manager: EntityManager;
  /** Petición del panel (cookie). */
  sesion?: SesionActual;
  /** Petición de la app de residentes (Bearer). Nunca vienen las dos. */
  residente?: SesionResidente;
  /** Spec 020: tramo de solo lectura a nombre de un residente (`ejecutarSistema`); sin sesión del panel ni del residente. */
  sistema?: ContextoSistema;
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

  /**
   * Spec 020: corre `fn` en la transacción de `manager` con el rol de contexto `sistema` de esa privada y en solo lectura
   * (`conContextoSistema`): lo usa el residente para su adeudo y el PDF de sus tickets, que leen tarifas, ciclos y usuarios que su
   * RLS no deja ver. Los ids de `ctx` (y los que reciba `fn`) deben salir de filas que ya leyó con su propia RLS.
   */
  ejecutarSistema<T>(manager: EntityManager, ctx: ContextoSistema, fn: () => Promise<T>): Promise<T> {
    return conContextoSistema(manager, ctx, () => almacen.run({ manager, sistema: { ...ctx } }, fn));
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

  /** La sesión del panel, o nada en el contexto de sistema (spec 020): para las lecturas que comparten los dos. */
  sesionOpcional(): SesionActual | undefined {
    return almacen.getStore()?.sesion;
  }

  /** Spec 020: si corre en el contexto de sistema (READ ONLY: sin `FOR SHARE` ni `FOR UPDATE`). */
  esSistema(): boolean {
    return almacen.getStore()?.sistema !== undefined;
  }

  /** La privada activa del panel (igual que `sesion().privadaActivaId as string`, que reemplaza) o la del contexto de sistema. */
  privadaActiva(): string {
    const a = almacen.getStore();
    if (a?.sesion) return a.sesion.privadaActivaId as string;
    if (a?.sistema) return a.sistema.privadaId;
    throw new Error('No hay sesión del panel ni contexto de sistema.');
  }

  /** La empresa de la sesión del panel o la del contexto de sistema. */
  empresaActiva(): string {
    const a = almacen.getStore();
    if (a?.sesion) return a.sesion.empresaId;
    if (a?.sistema) return a.sistema.empresaId;
    throw new Error('No hay sesión del panel ni contexto de sistema.');
  }

  sesionResidente(): SesionResidente {
    const a = almacen.getStore();
    if (!a?.residente) throw new Error('No hay sesión de residente en el contexto.');
    return a.residente;
  }
}
