import { Bitacora } from '../src/db/entidades';
import { crearOperador } from '../src/crear-operador';
import { conContexto } from '../src/db/contexto';
import { appHttp, baseAislada, cliente, crearDs, entrar } from './arnes';

describe('crear-operador (primer operador SaaS en producción)', () => {
  let base: Awaited<ReturnType<typeof baseAislada>>;
  const env = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => ({
    DATABASE_URL_MIGRACIONES: base.urlOwner, OPERADOR_USUARIO: 'operador.prod', OPERADOR_CONTRASENA: 'contrasena-larga-1', APP_ENV: 'production', ...extra,
  });
  beforeAll(async () => {
    base = await baseAislada();
  });
  afterAll(() => base.destruir());

  it('exige usuario válido y contraseña de 12 caracteres o más, sin tocar la base', async () => {
    await expect(crearOperador(env({ OPERADOR_CONTRASENA: 'corta-11-ch' }))).rejects.toThrow(/12 caracteres/);
    await expect(crearOperador(env({ OPERADOR_CONTRASENA: '' }))).rejects.toThrow(/OPERADOR_CONTRASENA/);
    await expect(crearOperador(env({ OPERADOR_USUARIO: 'AB' }))).rejects.toThrow(/OPERADOR_USUARIO/);
    await expect(crearOperador(env({ DATABASE_URL_MIGRACIONES: '' }))).rejects.toThrow(/DATABASE_URL_MIGRACIONES/);
    try {
      await crearOperador(env({ OPERADOR_CONTRASENA: 'corta' }));
    } catch (e) {
      expect((e as Error).message).not.toContain('corta-secreta'); // los errores no repiten la contraseña
    }
  });

  it('crea el operador (argon2id), entra a la app y deja entrada en la bitácora', async () => {
    expect(await crearOperador(env())).toBe('creado');
    const app = await appHttp(base.urlApp);
    try {
      const op = await entrar(app, 'operador.prod', 'contrasena-larga-1');
      expect(op.res.status).toBe(200);
      expect(op.res.body).toMatchObject({ usuario: { nombre: 'Operador de la plataforma', rol: 'operador' }, empresa: null });
      expect((await cliente(app, op.cookie).get('/api/v1/plataforma/empresas')).status).toBe(200);
      expect((await entrar(app, 'operador.prod', 'otra-contrasena-12')).res.status).toBe(401);
    } finally {
      await app.close();
    }
    const ds = crearDs(base.urlApp, 1);
    await ds.initialize();
    const entradas = await conContexto(ds, { empresaId: null, privadas: [], rol: 'operador' }, (m) => m.find(Bitacora, { where: { accion: 'crear_operador' } }));
    await ds.destroy();
    expect(entradas).toHaveLength(1);
    expect(entradas[0]).toMatchObject({ entidad: 'usuario', empresaId: null, despues: { usuario: 'operador.prod', rol: 'operador' } });
    expect(entradas[0].usuarioId).toBe(entradas[0].entidadId);
  });

  it('es idempotente: si el usuario ya existe no lo cambia (ni su contraseña) y lo avisa', async () => {
    expect(await crearOperador(env({ OPERADOR_CONTRASENA: 'otra-contrasena-12', OPERADOR_NOMBRE: 'Otro nombre' }))).toBe('existente');
    const app = await appHttp(base.urlApp);
    try {
      expect((await entrar(app, 'operador.prod', 'contrasena-larga-1')).res.status).toBe(200);
      expect((await entrar(app, 'operador.prod', 'otra-contrasena-12')).res.status).toBe(401);
    } finally {
      await app.close();
    }
  });

  it('keyloop_app no puede crear operadores por su cuenta', async () => {
    const ds = crearDs(base.urlApp, 1);
    await ds.initialize();
    await expect(ds.query("SELECT acceso_crear_operador('intruso.demo', 'x', 'x')")).rejects.toThrow(/permission denied/);
    await ds.destroy();
  });
});
