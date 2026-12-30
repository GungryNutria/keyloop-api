import type { ExecutionContext } from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import { AVISO_PRIVACIDAD_VIGENTE } from '../core/aviso-privacidad';
import { TERMINOS_VIGENTES } from '../core/terminos';
import type { AccesoResidenteDb, TitularResidente } from '../db/acceso-residente';
import type { Config } from './config';
import { ErrorApi } from './error-api';
import { ResidenteGuard } from './guards';
import type { SesionResidente } from './sesion';

const T: TitularResidente = { id: 'tit-1', empresaId: 'emp-1', privadaId: 'priv-1', privadaNombre: 'Demo Norte', unidad: null, nombre: 'María' };

/** Spec 023 y 025 (T-5): las compuertas ACEPTAR_AVISO y ACEPTAR_TERMINOS de `ResidenteGuard`, en ese orden. */
describe('ResidenteGuard: compuertas del aviso y de los términos', () => {
  function armar(aviso: boolean, terminos: boolean, meta: Record<string, boolean> = {}) {
    const acceso = {
      resolverSesion: jest.fn(async () => ({ sesionId: 's', cuentaId: 'cuenta-1', celular: '8710000001', titulares: [T], titularActivoId: T.id })),
      documentosAceptados: jest.fn(async () => ({ avisoAceptado: aviso, terminosAceptados: terminos })),
      cerrarSesion: jest.fn(),
    };
    const reflector = { getAllAndOverride: (k: string) => ({ residente: true, ...meta })[k] } as unknown as Reflector;
    const config = { residentesHabilitado: true, residenteSesion: { vidaMaximaDias: 30, inactividadDias: 7 } } as unknown as Config;
    const req: { headers: Record<string, string>; residente?: SesionResidente } = { headers: { authorization: 'Bearer token-de-prueba' } };
    const ctx = { getHandler: () => null, getClass: () => null, switchToHttp: () => ({ getRequest: () => req }) } as unknown as ExecutionContext;
    const guard = new ResidenteGuard(reflector, acceso as unknown as AccesoResidenteDb, config);
    return { correr: () => guard.canActivate(ctx), acceso, req };
  }
  const codigo = async (p: Promise<unknown>) => {
    const e = (await p.then(() => null, (x: unknown) => x)) as ErrorApi;
    expect(e).toBeInstanceOf(ErrorApi);
    return `${e.getStatus()} ${(e.getResponse() as { codigo: string }).codigo}`;
  };

  it('lee las dos aceptaciones de una vez, con la cuenta y las versiones vigentes', async () => {
    const { correr, acceso } = armar(true, true);
    await correr();
    expect(acceso.documentosAceptados).toHaveBeenCalledTimes(1);
    expect(acceso.documentosAceptados).toHaveBeenCalledWith('cuenta-1', AVISO_PRIVACIDAD_VIGENTE.version, TERMINOS_VIGENTES.version);
  });

  it('con el aviso y sin los términos → 409 ACEPTAR_TERMINOS', async () => {
    expect(await codigo(armar(true, false).correr())).toBe('409 ACEPTAR_TERMINOS');
  });

  it('sin ninguno de los dos → primero 409 ACEPTAR_AVISO', async () => {
    expect(await codigo(armar(false, false).correr())).toBe('409 ACEPTAR_AVISO');
  });

  it('sin el aviso y con los términos → 409 ACEPTAR_AVISO', async () => {
    expect(await codigo(armar(false, true).correr())).toBe('409 ACEPTAR_AVISO');
  });

  it('con los dos pasa y la sesión lleva los dos estados', async () => {
    const { correr, req } = armar(true, true);
    expect(await correr()).toBe(true);
    expect(req.residente).toMatchObject({ cuentaId: 'cuenta-1', canal: 'app', avisoAceptado: true, terminosAceptados: true });
  });

  it('@SinAviso() se salta las dos compuertas y la sesión dice qué falta', async () => {
    const { correr, req } = armar(false, false, { sinAviso: true });
    expect(await correr()).toBe(true);
    expect(req.residente).toMatchObject({ avisoAceptado: false, terminosAceptados: false });
  });
});
