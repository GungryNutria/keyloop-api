import { escenarioHttp } from './arnes';

describe('catálogo de descuentos (AC-83)', () => {
  let e: Awaited<ReturnType<typeof escenarioHttp>>;
  beforeAll(async () => {
    e = await escenarioHttp(['admin.demo', 'super.norte', 'caja.norte']);
  });
  afterAll(() => e.cerrar());

  const nombres = async (u: string) => ((await e.api(u).get('/api/v1/descuentos')).body as { nombre: string }[]).map((d) => d.nombre);

  it('F1 trae "Demo 10 %" y "Porta tag de cortesía", y los ven C S A', async () => {
    for (const u of ['admin.demo', 'super.norte', 'caja.norte']) expect(await nombres(u)).toEqual(['Demo 10 %', 'Porta tag de cortesía']);
  });

  it('AC-83: admin.demo crea "Demo $20" y lo desactiva; el cajero ya no lo ve y el administrador sí', async () => {
    const api = e.api('admin.demo');
    const d = await api.post('/api/v1/descuentos', { nombre: 'Demo $20', tipo: 'monto', valor: 2000, aplicaA: 'mensualidades' });
    expect([d.status, d.body.activo, d.body.valor]).toEqual([201, true, 2000]);
    expect(await nombres('caja.norte')).toContain('Demo $20');

    const off = await api.patch(`/api/v1/descuentos/${d.body.id}`, { activo: false });
    expect([off.status, off.body.activo]).toEqual([200, false]);
    expect(await nombres('caja.norte')).not.toContain('Demo $20');
    expect(await nombres('admin.demo')).toContain('Demo $20');

    const log = await e.api('super.norte').get('/api/v1/bitacora?entidad=descuento');
    expect(log.body.items.map((i: { accion: string }) => i.accion)).toEqual(['desactivar', 'crear']);
  });

  it('AC-83: super.norte y caja.norte no crean ni cambian descuentos', async () => {
    const lista = (await e.api('admin.demo').get('/api/v1/descuentos')).body;
    for (const u of ['super.norte', 'caja.norte']) {
      expect((await e.api(u).post('/api/v1/descuentos', { nombre: 'X', tipo: 'monto', valor: 1, aplicaA: 'mensualidades' })).status).toBe(403);
      expect((await e.api(u).patch(`/api/v1/descuentos/${lista[0].id}`, { activo: false })).status).toBe(403);
    }
  });

  it('validación: un porcentaje no pasa de 100 % y los tipos son los del catálogo', async () => {
    const api = e.api('admin.demo');
    const r = await api.post('/api/v1/descuentos', { nombre: 'Mucho', tipo: 'porcentaje', valor: 10001, aplicaA: 'porta_tag' });
    expect([r.status, r.body.campos[0].campo]).toEqual([400, 'valor']);
    expect((await api.post('/api/v1/descuentos', { nombre: 'X', tipo: 'otro', valor: 1, aplicaA: 'porta_tag' })).status).toBe(400);
    expect((await api.post('/api/v1/descuentos', { nombre: 'X', tipo: 'monto', valor: 1, aplicaA: 'todo' })).status).toBe(400);
    const lista = (await api.get('/api/v1/descuentos')).body;
    expect((await api.patch(`/api/v1/descuentos/${lista[0].id}`, { tipo: 'porcentaje', valor: 20000 })).status).toBe(400);
  });
});
