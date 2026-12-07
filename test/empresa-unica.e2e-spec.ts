import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cliente, escenarioHttp } from './arnes';

const V = '/api/v1';

describe('empresa única: sin plataforma ni operador (AC-1, REQ-1, REQ-2)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte']);
  });
  afterAll(() => e.cerrar());

  const SIN_RUTA = ['get', 'post'] as const;
  const RUTAS = ['/plataforma/empresas', `/plataforma/empresas/${'00000000-0000-4000-8000-000000000001'}/privadas`];

  it('AC-1: las rutas de plataforma responden igual que una ruta inexistente, con y sin sesión y para cualquier rol', async () => {
    for (const u of ['admin.demo', 'super.norte', 'caja.norte']) {
      const api = e.api(u);
      const referencia = await api.get(`${V}/no-existe`);
      expect(referencia.status).toBe(404);
      for (const ruta of RUTAS) {
        for (const metodo of SIN_RUTA) {
          const r = await api[metodo](`${V}${ruta}`, metodo === 'post' ? { nombre: 'X' } : undefined);
          expect([u, metodo, ruta, r.status, r.body]).toEqual([u, metodo, ruta, 404, referencia.body]);
        }
      }
    }
  });

  it('AC-1: sin sesión también responden como una ruta inexistente (no 401)', async () => {
    const anonimo = cliente(e.app);
    const referencia = await anonimo.get(`${V}/no-existe`);
    for (const ruta of RUTAS) {
      const r = await anonimo.get(`${V}${ruta}`);
      expect([ruta, r.status, r.body]).toEqual([ruta, referencia.status, referencia.body]);
    }
  });

  it('no existe el usuario operador ni se puede crear uno con ese rol', async () => {
    const entrada = await e.api('admin.demo').post(`${V}/usuarios`, { usuario: 'otro.operador', nombre: 'Otro', rol: 'operador', privadaIds: [], contrasena: 'demo-f1-no-real-3' });
    expect(entrada.status).toBe(400);
    const sesion = await e.api('admin.demo').get(`${V}/sesion`);
    expect([sesion.body.usuario.rol, sesion.body.empresa.nombre]).toEqual(['administrador', 'InnovAccess']);
  });

  it('el contrato publica POST /privadas y ya no tiene /plataforma ni rol operador', async () => {
    const texto = readFileSync(join(__dirname, '..', 'openapi.json'), 'utf8');
    const rutas = Object.keys((JSON.parse(texto) as { paths: object }).paths);
    expect(rutas.filter((r) => r.includes('plataforma'))).toEqual([]);
    expect(rutas).toContain('/api/v1/privadas');
    expect(texto).not.toContain('operador');
  });
});
