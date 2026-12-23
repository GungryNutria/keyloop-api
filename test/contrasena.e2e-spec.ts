import { INestApplication } from '@nestjs/common';
import { appHttp, baseAislada, cliente, entrar, PASSWORD } from './arnes';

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

describe('un administrador restablece la contraseña de otro usuario (PATCH /usuarios/:id)', () => {
  let base: Awaited<ReturnType<typeof baseAislada>>;
  let app: INestApplication;
  let admin: Awaited<ReturnType<typeof entrar>>;
  let supervisor: Awaited<ReturnType<typeof entrar>>; // con una sola privada: ya entra con ella activa y puede ver la bitácora
  const V = '/api/v1';
  const NUEVA = 'restablecida-segura-1';

  beforeAll(async () => {
    base = await baseAislada();
    app = await appHttp(base.urlApp);
    admin = await entrar(app, 'admin.demo');
    supervisor = await entrar(app, 'super.norte');
  });
  afterAll(async () => {
    await app.close();
    await base.destruir();
  });

  const bitacora = async (id: string) => (await supervisor.api.get(`${V}/bitacora?entidad=usuario&entidadId=${id}`)).body.items as { accion: string; antes: unknown; despues: unknown; usuarioId: string }[];

  it('solo la contraseña: una entrada `restablecer_contrasena`, sin `editar`, sin la contraseña ni el hash', async () => {
    const caja = await entrar(app, 'caja.norte');
    const id = caja.res.body.usuario.id;
    expect((await admin.api.patch(`${V}/usuarios/${id}`, { contrasena: NUEVA })).status).toBe(200);
    expect((await caja.api.get(`${V}/sesion`)).status).toBe(401); // sus sesiones se cerraron
    expect((await entrar(app, 'caja.norte', NUEVA)).res.status).toBe(200);

    const items = await bitacora(id);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ accion: 'restablecer_contrasena', usuarioId: admin.res.body.usuario.id, antes: null, despues: { sesionesCerradas: 1 } });
    expect(JSON.stringify(items)).not.toContain(NUEVA);
    expect(JSON.stringify(items)).not.toContain('argon2');
  });

  it('contraseña y otros datos: quedan los dos hechos; otro dato que no cambia no agrega `editar`', async () => {
    const id = (await entrar(app, 'caja.sur')).res.body.usuario.id;
    expect((await admin.api.patch(`${V}/usuarios/${id}`, { contrasena: NUEVA, nombre: 'Caja Sur Nueva' })).status).toBe(200);
    const items = await bitacora(id);
    expect(items.map((x) => x.accion).sort()).toEqual(['editar', 'restablecer_contrasena']);
    expect(items.find((x) => x.accion === 'editar')).toMatchObject({ antes: { nombre: 'caja.sur' }, despues: { nombre: 'Caja Sur Nueva' } });
    expect(JSON.stringify(items)).not.toContain(NUEVA);
    expect(JSON.stringify(items)).not.toContain('argon2');

    expect((await admin.api.patch(`${V}/usuarios/${id}`, { contrasena: NUEVA, nombre: 'Caja Sur Nueva' })).status).toBe(200);
    expect((await bitacora(id)).map((x) => x.accion).sort()).toEqual(['editar', 'restablecer_contrasena', 'restablecer_contrasena']);
  });

  it('las mismas privadas en otro orden no son un cambio; una contraseña nula da 400 y no cambia nada', async () => {
    const { res } = await entrar(app, 'caja.ambas');
    const id = res.body.usuario.id;
    const ids = (res.body.privadas as { id: string }[]).map((p) => p.id);
    expect(ids).toHaveLength(2);
    for (const privadaIds of [ids, [...ids].reverse()]) expect((await admin.api.patch(`${V}/usuarios/${id}`, { contrasena: NUEVA, privadaIds })).status).toBe(200);
    expect((await bitacora(id)).map((x) => x.accion)).toEqual(['restablecer_contrasena', 'restablecer_contrasena']);

    const nula = await admin.api.patch(`${V}/usuarios/${id}`, { contrasena: null, nombre: 'No debe guardarse' });
    expect([nula.status, nula.body.codigo, nula.body.campos[0].campo]).toEqual([400, 'VALIDACION', 'contrasena']);
    expect(await bitacora(id)).toHaveLength(2);
  });

  it('lleva 12 caracteres como mínimo: con 11 da 400 y no cambia nada; con 12 pasa', async () => {
    const id = (await entrar(app, 'caja2.norte')).res.body.usuario.id;
    const corta = await admin.api.patch(`${V}/usuarios/${id}`, { contrasena: 'x'.repeat(11) });
    expect([corta.status, corta.body.codigo, corta.body.campos[0].campo]).toEqual([400, 'VALIDACION', 'contrasena']);
    expect((await entrar(app, 'caja2.norte')).res.status).toBe(200);
    expect((await admin.api.patch(`${V}/usuarios/${id}`, { contrasena: 'x'.repeat(12) })).status).toBe(200);
    expect((await entrar(app, 'caja2.norte', 'x'.repeat(12))).res.status).toBe(200);
  });

  it('la propia se rechaza (también con el id en mayúsculas) y no cambia nada; los demás datos propios sí se editan', async () => {
    const id = admin.res.body.usuario.id as string;
    for (const ruta of [id, id.toUpperCase()]) {
      const r = await admin.api.patch(`${V}/usuarios/${ruta}`, { contrasena: NUEVA, nombre: 'No debe guardarse' });
      expect([r.status, r.body.codigo]).toEqual([422, 'CONTRASENA_PROPIA']);
      expect(r.body.mensaje).toContain('Cambiar contraseña');
    }
    expect(await bitacora(id)).toHaveLength(0);
    expect((await admin.api.get(`${V}/sesion`)).status).toBe(200); // su sesión sigue
    expect((await entrar(app, 'admin.demo', NUEVA)).res.status).toBe(401);
    expect((await entrar(app, 'admin.demo')).res.status).toBe(200);
    expect((await admin.api.patch(`${V}/usuarios/${id}`, { nombre: 'Admin Editado' })).status).toBe(200);
    expect((await bitacora(id)).map((x) => x.accion)).toEqual(['editar']);
  });
});
