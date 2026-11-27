import { INestApplication } from '@nestjs/common';
import { appHttp, baseAislada, cliente, entrar, PASSWORD } from './arnes';
import { crearOperador } from '../src/crear-operador';

describe('cambio de contraseña propio (DT-2)', () => {
  let base: Awaited<ReturnType<typeof baseAislada>>;
  let app: INestApplication;
  const V = '/api/v1';
  const NUEVA = 'nueva-contrasena-segura-1';

  beforeAll(async () => {
    base = await baseAislada();
    app = await appHttp(base.urlApp);
  });
  afterAll(async () => {
    await app.close();
    await base.destruir();
  });

  const cambiar = (api: ReturnType<typeof cliente>, actual: string, nueva: string) => api.put(`${V}/sesion/contrasena`, { actual, nueva });

  it('sin sesión, 401; sin Origin, 403', async () => {
    expect((await cambiar(cliente(app), PASSWORD, NUEVA)).status).toBe(401);
    const { cookie } = await entrar(app, 'caja.sur');
    expect((await cambiar(cliente(app, cookie, null), PASSWORD, NUEVA)).body.codigo).toBe('ORIGEN_INVALIDO');
  });

  it('la nueva lleva 12 caracteres como mínimo y debe ser distinta de la actual', async () => {
    const { api } = await entrar(app, 'caja.sur');
    const corta = await cambiar(api, PASSWORD, 'corta-11-ch');
    expect([corta.status, corta.body.codigo, corta.body.campos[0].campo]).toEqual([400, 'VALIDACION', 'nueva']);
    const igual = await cambiar(api, PASSWORD, PASSWORD);
    expect([igual.status, igual.body.campos[0].codigo]).toEqual([400, 'igual']);
    expect((await api.put(`${V}/sesion/contrasena`, { actual: PASSWORD })).status).toBe(400);
    expect((await entrar(app, 'caja.sur')).res.status).toBe(200); // nada cambió
  });

  it('pide la contraseña actual: si no es, 422 CONTRASENA_INCORRECTA; a la quinta falla, 429', async () => {
    const { api } = await entrar(app, 'caja.ambas');
    for (let i = 0; i < 5; i++) {
      const r = await cambiar(api, 'no-es-la-actual-123', NUEVA);
      expect([r.status, r.body.codigo]).toEqual([422, 'CONTRASENA_INCORRECTA']);
    }
    const bloqueado = await cambiar(api, PASSWORD, NUEVA);
    expect([bloqueado.status, bloqueado.body.codigo]).toEqual([429, 'DEMASIADOS_INTENTOS']);
    expect((await entrar(app, 'caja.ambas')).res.status).toBe(200); // el límite es del cambio, no de entrar
    expect((await entrar(app, 'caja.ambas', NUEVA)).res.status).toBe(401); // y no cambió nada
  });

  it('cambia la contraseña, cierra las demás sesiones del usuario, conserva la actual y deja bitácora', async () => {
    const a = await entrar(app, 'caja.norte');
    const b = await entrar(app, 'caja.norte');
    const otro = await entrar(app, 'caja2.norte');
    const r = await cambiar(a.api, PASSWORD, NUEVA);
    expect([r.status, r.body]).toEqual([200, { sesionesCerradas: 1 }]);

    expect((await a.api.get(`${V}/sesion`)).status).toBe(200); // la sesión actual sigue
    expect((await b.api.get(`${V}/sesion`)).status).toBe(401); // las demás se cerraron
    expect((await otro.api.get(`${V}/sesion`)).status).toBe(200); // las de otros usuarios no
    expect((await entrar(app, 'caja.norte')).res.status).toBe(401); // la anterior ya no sirve
    expect((await entrar(app, 'caja.norte', NUEVA)).res.status).toBe(200);

    const sup = await entrar(app, 'super.norte');
    const log = await sup.api.get(`${V}/bitacora?entidad=usuario&entidadId=${a.res.body.usuario.id}`);
    expect(log.body.items[0]).toMatchObject({ accion: 'cambiar_contrasena', usuarioId: a.res.body.usuario.id, despues: { sesionesCerradas: 1 } });
    expect(JSON.stringify(log.body)).not.toContain(NUEVA);
    expect(JSON.stringify(log.body)).not.toContain('argon2');
  });

  it('funciona para el administrador y vuelve a funcionar tras cambiarla (el conteo de intentos se reinicia)', async () => {
    const { api } = await entrar(app, 'admin.demo');
    expect((await cambiar(api, PASSWORD, NUEVA)).status).toBe(200);
    expect((await cambiar(api, NUEVA, 'otra-contrasena-segura-2')).status).toBe(200);
    expect((await entrar(app, 'admin.demo', 'otra-contrasena-segura-2')).res.status).toBe(200);
  });

  it('funciona para el operador, que no tiene política de actualización sobre usuarios', async () => {
    const { api } = await entrar(app, 'operador');
    const r = await cambiar(api, PASSWORD, NUEVA);
    expect([r.status, r.body.sesionesCerradas]).toEqual([200, 0]);
    expect((await entrar(app, 'operador')).res.status).toBe(401);
    const de_nuevo = await entrar(app, 'operador', NUEVA);
    expect(de_nuevo.res.status).toBe(200);
    expect((await de_nuevo.api.get(`${V}/plataforma/empresas`)).status).toBe(200);
  });

  it('el operador creado por crear-operador también la cambia', async () => {
    await crearOperador({ DATABASE_URL_MIGRACIONES: base.urlOwner, OPERADOR_USUARIO: 'operador.prod', OPERADOR_CONTRASENA: 'contrasena-larga-1' });
    const { api } = await entrar(app, 'operador.prod', 'contrasena-larga-1');
    expect((await cambiar(api, 'contrasena-larga-1', NUEVA)).status).toBe(200);
    expect((await entrar(app, 'operador.prod', NUEVA)).res.status).toBe(200);
  });

  it('keyloop_app no puede cambiar una contraseña sin una sesión válida', async () => {
    const { crearDs } = await import('./arnes');
    const ds = crearDs(base.urlApp, 1);
    await ds.initialize();
    const [f] = await ds.query("SELECT acceso_cambiar_contrasena('token-inventado', 'hash', interval '4 hours') AS c");
    expect(f.c).toBeNull();
    expect((await ds.query("SELECT acceso_hash_sesion('token-inventado', interval '4 hours') AS h"))[0].h).toBeNull();
    await ds.destroy();
  });
});
