import { cargarConfig } from './config';

const base = {
  APP_ENV: 'development',
  DATABASE_URL: 'postgres://app:x@localhost:5432/keyloop',
  DATABASE_URL_MIGRACIONES: 'postgres://owner:x@localhost:5432/keyloop',
  APP_ORIGEN: 'http://localhost:5173',
};

describe('cargarConfig', () => {
  it('acepta un entorno válido y usa el puerto 3000 por omisión', () => {
    const c = cargarConfig(base);
    expect(c.puerto).toBe(3000);
    expect(c.appOrigen).toBe('http://localhost:5173');
  });

  it('falla juntando todos los problemas', () => {
    expect(() => cargarConfig({ APP_ENV: 'otro' })).toThrow(/APP_ENV.*DATABASE_URL.*APP_ORIGEN/s);
  });

  it('rechaza un APP_ORIGEN con ruta', () => {
    expect(() => cargarConfig({ ...base, APP_ORIGEN: 'http://x.test/app' })).toThrow(/APP_ORIGEN/);
  });

  it('KEYLOOP_HOY se respeta fuera de producción', () => {
    expect(cargarConfig({ ...base, KEYLOOP_HOY: '2026-12-05' }).keyloopHoy).toBe('2026-12-05');
  });

  it('KEYLOOP_HOY se ignora en producción', () => {
    expect(cargarConfig({ ...base, APP_ENV: 'production', KEYLOOP_HOY: '2026-12-05' }).keyloopHoy).toBeUndefined();
  });

  it('rechaza un KEYLOOP_HOY mal formado', () => {
    expect(() => cargarConfig({ ...base, KEYLOOP_HOY: '5/12/2026' })).toThrow(/KEYLOOP_HOY/);
  });
});
