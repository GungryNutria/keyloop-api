import type { CallHandler, ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { of } from 'rxjs';
import type { DataSource } from 'typeorm';
import type { Config } from '../../comun/config';
import { OrigenGuard } from '../../comun/guards';
import { NOMBRE_COOKIE_RESIDENTE } from '../../comun/sesion';
import { TransaccionInterceptor } from '../../comun/transaccion.interceptor';
import { crearValidationPipe } from '../../comun/validacion';
import type { ContextoSolicitud } from '../../db/contexto-solicitud';
import { PagosEnLineaController } from './pagos-en-linea.controller';
import { CrearPagoEnLineaDto } from './pagos-en-linea.dto';

// El módulo del controller importa el de cobro (PDF con pdfkit, ESM): aquí solo importan los decoradores del controller.
jest.mock('../cobro/cobro.controller', () => ({ CobroModule: class {} }));

const ORIGEN = 'https://keyloop.example';
const RUTAS = ['crear', 'ver', 'aPagar'] as const;
const ctx = (ruta: (typeof RUTAS)[number], req: object) =>
  ({ getHandler: () => PagosEnLineaController.prototype[ruta], getClass: () => PagosEnLineaController, switchToHttp: () => ({ getRequest: () => req }) }) as unknown as ExecutionContext;
const codigo = (fn: () => unknown) => {
  try {
    return fn();
  } catch (e) {
    const x = e as { getStatus: () => number; getResponse: () => { codigo: string } };
    return `${x.getStatus()} ${x.getResponse().codigo}`;
  }
};

/** Las piezas transversales del Pagar (spec 020 F2, T-2) sobre el controller real: sin transacción, el cuerpo vacío y el Origin (S14). */
describe('PagosEnLineaController: lo transversal (spec 020 F2, T-2)', () => {
  it('AC-27 / H6: POST y GET llevan @SinTransaccion y el interceptor no abre ninguna transacción (ni toca el DataSource)', async () => {
    const reflector = new Reflector();
    const ds = new Proxy({}, { get: () => { throw new Error('abrió una transacción'); } }) as unknown as DataSource;
    const interceptor = new TransaccionInterceptor(ds, {} as ContextoSolicitud, reflector);
    for (const ruta of RUTAS) {
      expect([ruta, reflector.getAllAndOverride<boolean>('sinTransaccion', [PagosEnLineaController.prototype[ruta], PagosEnLineaController])]).toEqual([ruta, true]);
      const next: CallHandler = { handle: jest.fn(() => of('respuesta')) };
      const req = { residente: { cuentaId: 'c', titular: { id: 't', empresaId: 'e', privadaId: 'p' } } };
      await expect(new Promise((ok, mal) => interceptor.intercept(ctx(ruta, req), next).subscribe({ next: ok, error: mal }))).resolves.toBe('respuesta');
      expect(next.handle).toHaveBeenCalledTimes(1);
    }
  });

  it('AC-2 / T-2b: el cuerpo del Pagar es solo `terminos.version` (obligatorio); un monto, un titular o un método son 400 VALIDACION (el pipe global real)', async () => {
    const pipe = crearValidationPipe();
    const validar = (cuerpo: unknown) => pipe.transform(cuerpo, { type: 'body', metatype: CrearPagoEnLineaDto }).then(() => 'ok', (e) => `${e.getStatus()} ${e.getResponse().codigo}`);
    const terminos = { version: '2026-12-19' };
    expect(await validar({ terminos })).toBe('ok');
    for (const cuerpo of [
      {}, { terminos: {} }, { terminos: { version: 'ayer' } }, { terminos: { version: '2026-12-19', sha256: 'a'.repeat(64) } },
      { terminos, totalCentavos: 1 }, { terminos, totalCentavos: 36000 }, { terminos, titularId: '00000000-0000-4000-8000-000000000000' }, { terminos, metodo: 'efectivo' }, { terminos, borrador: {} },
    ]) {
      expect([cuerpo, await validar(cuerpo)]).toEqual([cuerpo, '400 VALIDACION']);
    }
  });

  it('S14: con la cookie del residente, un POST con Origin ajeno o sin Origin es 403 ORIGEN_INVALIDO; con el Bearer (sin cookie) o un GET, pasa', () => {
    const guard = new OrigenGuard(new Reflector(), { appOrigen: ORIGEN } as Config);
    const cookie = `${NOMBRE_COOKIE_RESIDENTE}=token`;
    const pasa = (ruta: (typeof RUTAS)[number], method: string, headers: Record<string, string>) => codigo(() => guard.canActivate(ctx(ruta, { method, headers })));
    expect(pasa('crear', 'POST', { cookie, origin: 'https://otro.example' })).toBe('403 ORIGEN_INVALIDO');
    expect(pasa('crear', 'POST', { cookie })).toBe('403 ORIGEN_INVALIDO');
    expect(pasa('crear', 'POST', { cookie: `otra=1; ${cookie}`, origin: 'null' })).toBe('403 ORIGEN_INVALIDO');
    expect(pasa('crear', 'POST', { cookie, origin: ORIGEN })).toBe(true);
    expect(pasa('crear', 'POST', { authorization: 'Bearer x' })).toBe(true);
    expect(pasa('ver', 'GET', { cookie, origin: 'https://otro.example' })).toBe(true);
  });
});
