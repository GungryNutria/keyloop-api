import { INestApplication } from '@nestjs/common';
import { AccesoResidenteDb } from '../src/db/acceso-residente';
import { CELULARES_F1R, CORREOS_F1R, sembrarF1R } from '../src/db/semillas-f1r';
import { sembrar } from '../src/sembrar-f1r';
import { appHttp, baseAislada, crearDs, entrar, idsF1 } from './arnes';

describe('semilla F1-R (T-2): aditiva, repetible y con los estados de la spec 002', () => {
  const ids = idsF1();
  let base: Awaited<ReturnType<typeof baseAislada>>;
  let app: INestApplication;

  beforeAll(async () => {
    base = await baseAislada();
    const ds = crearDs(base.urlApp, 2);
    await ds.initialize();
    await sembrarF1R(ds);
    await sembrarF1R(ds); // repetir no duplica ni falla
    await ds.destroy();
    app = await appHttp(base.urlApp);
  });
  afterAll(async () => {
    await app.close();
    await base.destruir();
  });

  const estados = (f: { tags: { numero: string; estadoCobranza: string; estadoAdmin: string }[] }) => Object.fromEntries(f.tags.map((t) => [t.numero, `${t.estadoCobranza}/${t.estadoAdmin}`]));

  it('con KEYLOOP_HOY=2026-12-05 María queda MOROSO, SUSPENDER y SIN_PAGO, y Ana AVISAR y OK', async () => {
    const { api } = await entrar(app, 'caja.norte');
    const maria = (await api.get(`/api/v1/titulares/${ids.titulares.maria}`)).body;
    expect(estados(maria)).toEqual({ '10000001': 'MOROSO/activo', '10000002': 'SUSPENDER/activo', '10000006': 'SIN_PAGO/pendiente_activar' });
    expect(maria.correo).toBe(CORREOS_F1R.maria);
    const ana = (await api.get(`/api/v1/titulares/${ids.titulares.ana}`)).body;
    expect(estados(ana)).toEqual({ '10000003': 'AVISAR/activo', '10000005': 'OK/activo' });
    expect(ana).toMatchObject({ correo: CORREOS_F1R.ana, celular: CELULARES_F1R.ana, tenencia: null });
    expect(maria.celular).toBe(CELULARES_F1R.maria);
    expect(ana.vehiculos).toEqual([expect.objectContaining({ marcaModelo: 'Sedán Demo', placas: null })]);
    expect((await api.get(`/api/v1/titulares/${ids.titulares.jose}`)).body.correo).toBeNull();
  });

  it('María tiene cuenta con contraseña y Ana puede activar la suya; un celular ajeno no está registrado (spec 020)', async () => {
    const ds = crearDs(base.urlApp, 2);
    await ds.initialize();
    try {
      const acceso = new AccesoResidenteDb(ds);
      expect(await acceso.buscarCuenta(CELULARES_F1R.maria)).toMatchObject({ id: expect.any(String) });
      expect(await acceso.buscarCuenta(CELULARES_F1R.ana)).toBeNull();
      expect(await acceso.estadoCelular(CELULARES_F1R.maria)).toBe('contrasena');
      expect(await acceso.estadoCelular(CELULARES_F1R.ana)).toBe('codigo');
      expect(await acceso.estadoCelular('8719999999')).toBe('no_registrado');
    } finally {
      await ds.destroy();
    }
  });

  it('se niega a correr con APP_ENV=production', async () => {
    await expect(sembrar({ APP_ENV: 'production', DATABASE_URL: base.urlApp, DATABASE_URL_MIGRACIONES: base.urlApp, APP_ORIGEN: 'https://x.test' })).rejects.toThrow(/production/);
  });
});
