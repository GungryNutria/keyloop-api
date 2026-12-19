import { createHash } from 'node:crypto';
import type { ExecutionContext } from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import type { Config } from './config';
import { BotGuard, OrigenGuard } from './guards';

const sha = (x: string) => createHash('sha256').update(x).digest('hex');
const contexto = (headers: Record<string, string>, method = 'POST') =>
  ({ getHandler: () => null, getClass: () => null, switchToHttp: () => ({ getRequest: () => ({ headers, method }) }) }) as unknown as ExecutionContext;
const reflector = (alcance: string | undefined) => ({ getAllAndOverride: (k: string) => (k === 'bot' ? alcance : undefined) }) as unknown as Reflector;
const config = (modo: 'apagado' | 'activo') =>
  ({ appOrigen: 'https://web', bot: { modo, appSecret: 's', tokens: [{ sha256: sha('viejo'), alcances: ['avisos'] }, { sha256: sha('nuevo'), alcances: ['entrantes', 'avisos'] }] } }) as unknown as Config;
const codigo = (f: () => unknown) => {
  try {
    f();
  } catch (e) {
    return (e as { codigo?: string; getStatus: () => number }).getStatus() + ' ' + ((e as { getResponse: () => { codigo: string } }).getResponse().codigo ?? '');
  }
  return 'ok';
};

describe('BotGuard (spec 022)', () => {
  const g = (alcance: string | undefined, modo: 'apagado' | 'activo' = 'activo') => new BotGuard(reflector(alcance), config(modo));

  it('fuera de las rutas @Bot() no hace nada', () => {
    expect(g(undefined).canActivate(contexto({}))).toBe(true);
  });
  it('apagado: 404', () => {
    expect(codigo(() => g('entrantes', 'apagado').canActivate(contexto({ authorization: 'Bearer nuevo' })))).toBe('404 NO_ENCONTRADO');
  });
  it('Bearer de cualquiera de los dos tokens, con el alcance; si no, 401 o 403', () => {
    expect(g('entrantes').canActivate(contexto({ authorization: 'Bearer nuevo' }))).toBe(true);
    expect(g('avisos').canActivate(contexto({ authorization: 'bearer viejo' }))).toBe(true);
    expect(codigo(() => g('entrantes').canActivate(contexto({ authorization: 'Bearer viejo' })))).toBe('403 SIN_PERMISO');
    for (const h of [{} as Record<string, string>, { authorization: 'Bearer otro' }, { authorization: 'Basic nuevo' }, { authorization: 'nuevo' }]) expect(codigo(() => g('entrantes').canActivate(contexto(h)))).toBe('401 NO_AUTENTICADO');
  });
  it('con X-Forwarded-For (vino por el proxy público): 403 aunque traiga el token', () => {
    expect(codigo(() => g('entrantes').canActivate(contexto({ authorization: 'Bearer nuevo', 'x-forwarded-for': '203.0.113.9' })))).toBe('403 BOT_SOLO_RED_INTERNA');
  });
});

describe('OrigenGuard salta las rutas @Bot()', () => {
  it('sin Origin pasa en una ruta del bot y falla en una del panel', () => {
    expect(new OrigenGuard(reflector('entrantes'), config('activo')).canActivate(contexto({}))).toBe(true);
    expect(codigo(() => new OrigenGuard(reflector(undefined), config('activo')).canActivate(contexto({})))).toBe('403 ORIGEN_INVALIDO');
  });
});
