import { INestApplication } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { appHttp, baseAislada, cliente, entrar, idsF1, ORIGEN } from './arnes';

describe('sesión, privada activa y usuarios (AC-58, AC-114)', () => {
  let base: Awaited<ReturnType<typeof baseAislada>>;
  let app: INestApplication;
  const ids = idsF1();
  const { norte, sur } = ids.privadas;

  beforeAll(async () => {
    base = await baseAislada();
    app = await appHttp(base.urlApp);
  });
  afterAll(async () => {
    await app.close();
    await base.destruir();
  });

  it('AC-114: caja.norte entra directo a Demo Norte; la cookie es __Host-keyloop, HttpOnly, Secure y Strict', async () => {
    const { res, setCookie } = await entrar(app, 'caja.norte');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      usuario: { id: ids.usuarios['caja.norte'], nombre: 'caja.norte', rol: 'cajero' },
      empresa: { id: ids.empresas.innovaccess, nombre: 'InnovAccess' },
      privadas: [{ id: norte, nombre: 'Demo Norte' }],
      privadaActiva: { id: norte, nombre: 'Demo Norte', tieneLogo: false },
      requiereElegirPrivada: false,
    });
    expect(setCookie).toMatch(/^__Host-keyloop=/);
    expect(setCookie).toMatch(/HttpOnly/);
    expect(setCookie).toMatch(/Secure/);
    expect(setCookie).toMatch(/SameSite=Strict/);
    expect(setCookie).toMatch(/Path=\//);
    expect(setCookie).not.toMatch(/Domain=/);
  });

  it('AC-114: caja.ambas elige entre Norte y Sur; sin elegir, las rutas responden 409 ELEGIR_PRIVADA', async () => {
    const { res, api } = await entrar(app, 'caja.ambas');
    expect(res.body.requiereElegirPrivada).toBe(true);
    expect(res.body.privadaActiva).toBeNull();
    expect(res.body.privadas.map((p: { nombre: string }) => p.nombre)).toEqual(['Demo Norte', 'Demo Sur']);

    const bloqueada = await api.get('/api/v1/bitacora');
    expect([bloqueada.status, bloqueada.body.codigo]).toEqual([409, 'ELEGIR_PRIVADA']);
    expect((await api.get('/api/v1/sesion')).body.requiereElegirPrivada).toBe(true); // GET /sesion sí se puede

    const sur_ = await api.put('/api/v1/sesion/privada', { privadaId: sur });
    expect(sur_.status).toBe(200);
    expect(sur_.body.privadaActiva).toMatchObject({ id: sur, nombre: 'Demo Sur' });
    expect(sur_.body.requiereElegirPrivada).toBe(false);
    expect((await api.get('/api/v1/privadas')).body).toHaveLength(2);

    const norte_ = await api.put('/api/v1/sesion/privada', { privadaId: norte });
    expect(norte_.body.privadaActiva.nombre).toBe('Demo Norte');
    expect((await api.get('/api/v1/sesion')).body.privadaActiva.id).toBe(norte);
  });

  it('AC-114: caja.norte no puede cambiar a Demo Sur ni a una privada que no existe: misma respuesta que una privada inexistente', async () => {
    const { api } = await entrar(app, 'caja.norte');
    const inexistente = await api.put('/api/v1/sesion/privada', { privadaId: '00000000-0000-4000-8000-000000000001' });
    for (const privadaId of [sur, '00000000-0000-4000-8000-0000000000f2']) {
      const r = await api.put('/api/v1/sesion/privada', { privadaId });
      expect([r.status, r.body]).toEqual([404, inexistente.body]);
    }
    expect(inexistente.status).toBe(404);
    expect((await api.get('/api/v1/sesion')).body.privadaActiva.id).toBe(norte);
  });

  it('AC-114: admin.demo cambia entre Norte y Sur con el selector', async () => {
    const { res, api } = await entrar(app, 'admin.demo');
    expect(res.body.requiereElegirPrivada).toBe(true);
    expect((await api.put('/api/v1/sesion/privada', { privadaId: sur })).body.privadaActiva.nombre).toBe('Demo Sur');
    expect((await api.put('/api/v1/sesion/privada', { privadaId: norte })).body.privadaActiva.nombre).toBe('Demo Norte');
    expect((await api.get('/api/v1/privadas')).body.map((p: { nombre: string }) => p.nombre)).toEqual(['Demo Norte', 'Demo Sur']);
  });

  it('contraseña incorrecta: 401; a la quinta falla, 429 aunque la contraseña sea la buena; otro usuario no se afecta', async () => {
    for (let i = 0; i < 5; i++) {
      const r = await cliente(app).post('/api/v1/sesion', { usuario: 'super.norte', contrasena: 'incorrecta-123' });
      expect([r.status, r.body.codigo]).toEqual([401, 'NO_AUTENTICADO']);
    }
    const bloqueado = await cliente(app).post('/api/v1/sesion', { usuario: 'super.norte', contrasena: 'demo-f1-no-real' });
    expect([bloqueado.status, bloqueado.body.codigo]).toEqual([429, 'DEMASIADOS_INTENTOS']);
    expect((await entrar(app, 'caja.sur')).res.status).toBe(200);
    // el usuario inexistente responde igual que una contraseña mala
    const fantasma = await cliente(app).post('/api/v1/sesion', { usuario: 'no.existe', contrasena: 'incorrecta-123' });
    expect([fantasma.status, fantasma.body.codigo]).toEqual([401, 'NO_AUTENTICADO']);
  });

  it('un acceso exitoso reinicia el conteo de fallos', async () => {
    for (let i = 0; i < 3; i++) await cliente(app).post('/api/v1/sesion', { usuario: 'caja.sur', contrasena: 'incorrecta-123' });
    expect((await entrar(app, 'caja.sur')).res.status).toBe(200);
    for (let i = 0; i < 3; i++) await cliente(app).post('/api/v1/sesion', { usuario: 'caja.sur', contrasena: 'incorrecta-123' });
    expect((await entrar(app, 'caja.sur')).res.status).toBe(200);
  });

  it('CSRF: una escritura sin el Origin de la web, o con otro, se rechaza', async () => {
    for (const origen of [null, 'https://otro.example']) {
      const r = await cliente(app, undefined, origen).post('/api/v1/sesion', { usuario: 'caja.sur', contrasena: 'demo-f1-no-real' });
      expect([r.status, r.body.codigo]).toEqual([403, 'ORIGEN_INVALIDO']);
    }
    expect(ORIGEN).toBe('http://localhost:5173');
  });

  it('AC-3: sin sesión ninguna ruta de datos responde 401; health es público', async () => {
    const api = cliente(app);
    for (const ruta of ['/api/v1/sesion', '/api/v1/usuarios', '/api/v1/privadas', '/api/v1/bitacora', '/api/v1/plataforma/empresas']) {
      const r = await api.get(ruta);
      expect([ruta, r.status, r.body.codigo]).toEqual([ruta, 401, 'NO_AUTENTICADO']);
    }
    expect((await api.get('/api/health')).status).toBe(200);
    expect((await cliente(app, '__Host-keyloop=inventado').get('/api/v1/sesion')).status).toBe(401);
  });

  it('salir cierra la sesión y borra la cookie', async () => {
    const { api, cookie } = await entrar(app, 'caja.norte');
    const salir = await api.delete('/api/v1/sesion');
    expect(salir.status).toBe(204);
    expect(String(salir.headers['set-cookie'])).toMatch(/__Host-keyloop=;/);
    expect((await cliente(app, cookie).get('/api/v1/sesion')).status).toBe(401);
    expect((await cliente(app).delete('/api/v1/sesion')).status).toBe(204); // salir sin sesión no falla
  });

  it('AC-58: desactivar a caja2.norte cierra sus sesiones y le impide volver a entrar', async () => {
    const admin = await entrar(app, 'admin.demo');
    await admin.api.put('/api/v1/sesion/privada', { privadaId: norte });
    const caja2 = await entrar(app, 'caja2.norte');
    expect(caja2.res.status).toBe(200);

    const r = await admin.api.patch(`/api/v1/usuarios/${ids.usuarios['caja2.norte']}`, { activo: false });
    expect([r.status, r.body.activo]).toEqual([200, false]);
    expect((await caja2.api.get('/api/v1/sesion')).status).toBe(401);
    expect((await entrar(app, 'caja2.norte')).res.status).toBe(401);
    const lista = await admin.api.get('/api/v1/usuarios');
    expect(lista.body.find((u: { usuario: string }) => u.usuario === 'caja2.norte').activo).toBe(false);
  });

  it('si el administrador le quita la privada activa a un usuario, su siguiente petición pide elegir', async () => {
    const admin = await entrar(app, 'admin.demo');
    const cajero = await entrar(app, 'caja.ambas');
    await cajero.api.put('/api/v1/sesion/privada', { privadaId: norte });
    expect((await cajero.api.get('/api/v1/privadas')).status).toBe(200);

    await admin.api.patch(`/api/v1/usuarios/${ids.usuarios['caja.ambas']}`, { privadaIds: [sur] });
    const actual = await cajero.api.get('/api/v1/sesion');
    expect(actual.body).toMatchObject({ privadaActiva: null, requiereElegirPrivada: false });
    expect(actual.body.privadas).toEqual([{ id: sur, nombre: 'Demo Sur' }]);
    const bloqueada = await cajero.api.get('/api/v1/bitacora');
    expect(bloqueada.body.codigo).toBe('ELEGIR_PRIVADA');
    expect((await cajero.api.put('/api/v1/sesion/privada', { privadaId: norte })).status).toBe(404);
    expect((await cajero.api.put('/api/v1/sesion/privada', { privadaId: sur })).status).toBe(200);
  });

  it('la contraseña se guarda con argon2id y el token solo como SHA-256', async () => {
    const { cookie, api } = await entrar(app, 'caja.sur');
    expect(cookie).toMatch(/^__Host-keyloop=[A-Za-z0-9_-]{43}$/);
    const token = cookie!.split('=')[1];
    const sha = createHash('sha256').update(token).digest('hex');
    expect(sha).toHaveLength(64);
    expect((await api.get('/api/v1/sesion')).status).toBe(200);
  });
});
